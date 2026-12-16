import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileColdV3 } from '../artifacts/compiler-v3/compiler-v3-cold.js';
import { createLocalCompileSession } from '../artifacts/compiler-v3/compiler-v2.js';
import { createCompilerV3Session } from '../artifacts/compiler-v3/compiler-v3.js';
import { readLocalCompileOptions } from '../artifacts/compiler-v3/assembly.js';

const binary = readFileSync(new URL('../artifacts/compiler-v3/compiler-v3.wasm', import.meta.url));
const wasm = new WebAssembly.Module(binary);
const packaged = new WebAssembly.Module(readFileSync(new URL('../compiler-v3/prebuilt.wasm', import.meta.url)));
const session = createCompilerV3Session(wasm);
const reference = createLocalCompileSession();
const control = '<number bind="count" label="Count" initial="2">';
const component = '<panel title="Example">\n\n' + control + '\n\n## Results\nTotal {{ count + 1 }}.\n</panel>  ';
const fence = '\x60\x60\x60';
let comparisons = 0;

// The internal cold experiment and the production synchronous SDK have
// different ownership and loading contracts. Test both, never infer one from
// the other. A standalone Rust checkout may opt out by omitting both flags.
async function publicRoot() {
  const consumer = process.env.RMD_V3_CONSUMER;
  if (consumer) {
    const dir = join(consumer, 'node_modules/reactive-md');
    const target = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).exports['.'];
    return import(pathToFileURL(join(dir, typeof target === 'string' ? target : target.import)).href);
  }
  if (process.env.RMD_VERIFY_DISPATCH === '1') return import('reactive-md');
}
const sdk = await publicRoot();
const routes = { 'rust-blocks': 0, 'rust-hybrid': 0, 'rust-index': 0, js: 0 };

// Check the binary protocol before projecting through either compiler. Each
// edit starts with a real arena and must reproduce every word of a fresh one.
function checkArenaEdits() {
  const create = () => new WebAssembly.Instance(wasm).exports;
  // Compare a locally rebuilt editable arena against the shipped parser,
  // including CI hosts whose Rust compiler emits different binary bytes.
  const editor = create(), fresh = new WebAssembly.Instance(packaged).exports;
  function write(api, address, text) {
    Buffer.from(api.memory.buffer, address, text.length * 2).write(text, 'utf16le');
  }
  function parse(api, source) {
    write(api, api.prepare_source(source.length), source);
    return api.parse_document();
  }
  function records(api, count) {
    return new Uint32Array(api.memory.buffer, api.records(), count * 7);
  }
  let edits = 0, reused = 0;
  const blocks = ['# Title', 'Text {{ value }}', '<panel title="Test">', control, '</panel>',
    '- a\n  - child\n- b', '> quote\n>> nested', '- x\n\n  more\n\n- y', '| a | b |\n|---|---|\n| 1 | 2 |', '    code', 'Next',
    fence + 'js\nx\n' + fence, '[ref]: /link', '## Last', 'End'];
  for (const newline of ['\n', '\r\n']) {
    const source = blocks.join('\n\n').replaceAll('\n', newline);
    for (let from = 0; from <= source.length; from++) {
      for (const insert of ['', '标🎮', newline, '    ', '- ', fence + newline]) {
        const to = Math.min(source.length, from + (insert ? 0 : 3));
        assert.ok(parse(editor, source) > 0);
        write(editor, editor.prepare_edit(insert.length), insert);
        const count = editor.parse_edit(from, to);
        const expected = parse(fresh, source.slice(0, from) + insert + source.slice(to));
        const detail = JSON.stringify({ from, to, insert, newline });
        assert.equal(count, expected, detail);
        if (count >= 0) {
          assert.deepStrictEqual(records(editor, count), records(fresh, expected), detail);
          reused += editor.reused_records();
        }
        edits++;
      }
    }
  }
  assert.ok(reused > 0);
  // Exercise one long-lived instance across repeated growth, shrinkage and
  // reference edits. The allocator should settle after warming both sizes.
  const before = blocks.join('\n\n').repeat(16);
  const at = before.lastIndexOf('/link');
  assert.ok(parse(editor, before) > 0);
  const sizes = [];
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 1000; i++) {
      const insert = i % 2 ? '' : '文档😀';
      write(editor, editor.prepare_edit(insert.length), insert);
      const count = editor.parse_edit(at, at + (i % 2 ? 4 : 0));
      assert.ok(editor.reused_records() > 0);
      const expected = parse(fresh, before.slice(0, at) + insert + before.slice(at));
      assert.deepStrictEqual(records(editor, count), records(fresh, expected));
      edits++;
    }
    sizes.push(editor.memory.buffer.byteLength);
  }
  assert.equal(sizes[2], sizes[1]);
  console.log('Wasm bytes after each 1000 edits:', sizes);
  console.log('Wasm record checks:', edits, 'reused:', reused);
}
checkArenaEdits();

async function compare(source, route, options, phase) {
  session.clear();
  reference.clear();
  const before = session.backendStats;
  const actual = session.compileShared(source, options, phase);
  const expected = reference.compileShared(source, options, phase);
  const label = JSON.stringify(source.slice(0, 80));
  assert.deepStrictEqual(actual, expected, label);
  if (sdk) {
    const settings = phase === undefined ? options : { ...options, sourcePhase: phase };
    const reports = [];
    const current = sdk.compileLocal(source, settings, { onBackend: report => reports.push(report) });
    const js = sdk.compileLocal(source, settings, { backend: 'v2' });
    assert.deepStrictEqual(current, js, 'Public dispatch IR or diagnostics: ' + label);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].backend, 'v3', 'Unexpected public fallback: ' + label);
    routes[reports[0].route]++;
  }
  const cold = await compileColdV3(wasm, source, options, phase);
  assert.deepStrictEqual(cold.result, expected, 'Cold entry: ' + label);
  const after = session.backendStats;
  const reasons = Object.keys(after.fallbacks).filter(key => after.fallbacks[key] > before.fallbacks[key]);
  const observed = after.accepted > before.accepted ? 'accepted' : reasons[0] ?? 'bypass';
  if (route) assert.equal(observed, route, label);
  if (observed === 'accepted') assert.ok(cold.route === 'accepted' || cold.route === 'static', label);
  comparisons++;
  return after.indexed > before.indexed ? 'indexed' : observed;
}

assert.throws(() => createCompilerV3Session(new WebAssembly.Module(
  Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
)), /Incompatible/);

// Race the first catalog load against successful and failing compiles.
// No suspended or partially rewritten private tree can become observable.
const concurrent = [
  'Bad {{ unassigned }}', '<number label="" initial="bad">', control,
  '<!-- reactive-md: local-draft-4 + macros -->\n\n' + component,
  '$$ \\notacommand $$', '<computed name="result" value="{{ unknown + 1 }}">',
];
const concurrentProducts = await Promise.all(concurrent.map(source => compileColdV3(wasm, source, undefined, 'final')));
for (let i = 0; i < concurrent.length; i++) {
  reference.clear();
  const baseline = reference.compileShared(concurrent[i], undefined, 'final', true);
  assert.deepStrictEqual(concurrentProducts[i].result, baseline);
  if (!i) assert.ok(baseline.diagnostics.length, 'First catalog request must include a diagnostic');
  comparisons++;
}

for (const text of [
  '', '   \t\n\r\n', '#', '###### ###  \n# hello # \t\n#### title#', '# a\n\n# a\n',
  '普通文本😀\ud800\r\n\r\n孤立代理\udc00', 'One  \nTwo\rThree\r\nFour\t ',
  '---\n\n_ _ _\n\n***', 'Hello **world** [a](https://test.org)',
  'Hello {{ "}}" }} {{ 1 + 2 }}!', component, '<panel>\n' + component + '\n</panel>',
  fence + 'ts extra\r\n<panel>\r\n{{ invalid }}\r\n  ' + fence + '\x60\t\r\n',
  '~~~\n~~~\n\n~~~~ md\n~~~\n~~~~', 'a'.repeat(75000) + '\n\n' + 'small\n\n'.repeat(2000),
  '    first\r\n    second\r\n\r\n    third  \r\n', '    {{ literal }}\n    <slider>',
  '> > hello\n> > **world**', '>>> nested', '>> 中文\r\n>> 😀', '[name][]\n\n[name]: /hello',
  '[text][ref] and [REF].\r\n\r\n[ref]: https://example.com "Title"',
  '![image][id]\n\n[id]: /img.png', '[foo](a~b "title")', '![alt](file.png "title")',
  'a **bold** <badge>ok</badge>', '[one][a] [two][b]\n\n[a]: /a\n[b]: /b',
  '\\[x + 1\\]', 'before\n\\[x + 1\\]', '\\[\r\nx^2\r\n\\]', '<badge>A</badge> <badge>B</badge>',
  '| A | B |\n| - | - |\n| {{ 1 }} | {{ "}}" }} |', '$$ x $$\n\n$$ x $$', '$$ \\badcmd $$\n\n$$ \\badcmd $$',
  '    indented', '> > deeply nested', '[a][b]\n\n[b]: https://example.org',
  '> quote\n> continued', '- list', 'Title\n===', 'Text\n---',
  '| A | B |\n| :- | -: |\n| a | b |', '> quote\r\n> **next**',
  '1. one\n2. two', '- [x] done\n- [ ] pending', '$$ x^2 $$',
  '<panel>\n| Col |\n| --- |\n| \x60a\\|b\x60 |\n</panel>',
  '<!-- reactive-md: local-draft-4 -->\n\n<theme name="default">\n\n# Title',
  '<!--a-->\r\n<!--b-->\r\n\r\nTitle', 'a <badge>ok</badge>!',
]) await compare(text, 'accepted');
await compare('one\ntwo', 'accepted', { markdownBreaks: true });
await compare('one\ntwo', 'accepted', { markdownBreaks: false });
await compare('Bad {{ 1 + }}', 'accepted');
assert.equal(session.compileShared('Bad {{ 1 + }}').ok, false);

await compare('unclosed {{', 'context');
for (const line of ['<input bind="dup" bind="dup" label="A">', '<input label="Alpha &amp; Beta">',
  '<input label="one" initial="{{ &quot;two&quot; }}">', '<input label="one" initial="{{ "two" }}">',
  '<input label="A" initial="x > y">', "<input label='A' initial='X'>", '<input label = "A">',
  '<input label="A" disabled>', '<input label="A" />', '<input label="😀" initial="☃️">',
  '<input label="A" ' + Array.from({length: 70}, (_, i) => 'a' + i + '="x"').join(' ') + '>',
  '<theme name="default">\n\n<panel title="Text">\n<badge tone="success">A</badge>\n</panel>']) {
  await compare(line);
  await compare('## Header\r\n\r\n' + line + '\r\n\r\nEnd');
}
await compare('p'.repeat(1023) + '\ud800\r\n\udc00😀' + 'q'.repeat(4096));
await compare('α'.repeat(512) + '\ud800' + 'β'.repeat(511));
for (const attrs of ['label="literal" bind="n"', 'label="a > b" min="oops"', 'label="min=x" min="oops"',
  'label="x" initial="{{ unknown }}"', 'label="x" initial="not a number"', 'label="x" bind="{{ n }}"',
  'label="x" initial="0" min="10"', 'label="x" max="0" min="1"', 'label="x" wrong="v"']) {
  await compare('<slider ' + attrs + '>');
}


// Native inline wrappers reserve a discarded paragraph ID just like an
// inline component. Continuations, unsafe attributes and nesting remain
// with the shared grammar whenever an isolated boundary cannot be proved.
for (const tag of ['sub', 'sup', 'mark', 'u', 'span']) {
  for (const body of ['x', '', '中文😀', '**bold**', '{{ 3 }}', '<br>', 'x y', ' foo ']) {
    const html = '<' + tag + '>' + body + '</' + tag + '>';
    await compare(html);
    await compare('a' + html + 'b' + html + '.');
    await compare('<panel>\r\n' + html + '\r\n</panel>');
  }
}
for (const text of ['<br>', '<br/>', 'a<br />b', 'H<sub>2</sub>O, x<sup>2</sup>.', '<mark>abc</mark>']) {
  await compare(text, 'accepted');
}
for (const text of ['<br>\nnext', 'last\n<br>', '<br>  ', '<br id="x">', '<br></br>', '<sub bad>x</sub>',
  'x<sup>a<sub>b</sub></sup>', '<mark>text</mark>\n\n' + control]) await compare(text);

// Exercise the bounded display recognizer and the full diagnostic route.
// Mix repeated, malformed and valid formulae; compare exact warning ranges.
for (const formula of [
  'x_1^2 + x^{a_1} + x^{a^{b}}', '\\frac{a}{b}', '\\sqrt{\\frac{a}{b}}', '\\mathrm{amp} \\sin x',
  '\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}', '\\begin{cases} y=1 \\\\ y=-1 \\end{cases}',
  '\\ce{2 H2 + O2 -> 2 H2O}', '\\ce{NaCl}', '\\ce{SO4^2-}', '\\ce{Bad + }',
  '\\href{https://example.org}{x}', '\\includegraphics{x}', '\\def\\x{a}', '\\sqrt',
  '\\sinus', '\\frac{1}', '\\frac{}{x}', '\\sqrt{', '\\begin{cases} x \\end{aligned}',
  '\\begin{aligned} x && z \\end{aligned}', 'x^2^3', 'x_1_2', 'x^', 'x ^ ^', 'x}a', '\\',
  '\\sqrt{'.repeat(130) + 'x' + '}'.repeat(130), 'a'.repeat(257), 'a'.repeat(50001),
]) {
  await compare(control + '\n\n$$ ' + formula + ' $$\n\n$$ ' + formula + ' $$');
  await compare('Inline $' + formula + '$ with $x^2$.');
}
const justFence = fence + 'js\nbody';
await compare(justFence, 'bypass');
assert.equal(session.stats.route, 'js');
assert.equal(session.stats.fallbackCodeUnits, justFence.length);
assert.equal(session.backendStats.retainedBlocks, 0);
for (const html of ['<span>word</span>', '<u>word</u>', '<mark>word</mark>', '<sup>word</sup>']) {
  await compare(html, 'accepted');
  assert.equal(session.stats.route, 'rust-blocks');
  assert.equal(session.stats.fallbackCodeUnits, undefined);
  if (sdk) {
    const reports = [];
    sdk.compileLocal(html, undefined, { onBackend: r => reports.push(r) });
    assert.equal(reports[0].route, 'rust-blocks');
  }
}
await compare('<p>Standalone text</p>', 'bypass');
assert.equal(session.stats.route, 'js');
assert.equal(session.backendStats.retainedBlocks, 0);
assert.equal(session.stats.fallbackCodeUnits, '<p>Standalone text</p>'.length);
await compare(fence + 'js\u2028extra\nbody\n' + fence, 'fence');
await compare('<number label="unfinished>', 'projection');
await compare('<panel>\nParagraph\n</card>', 'projection');
await compare('#\n\n'.repeat(10002), 'capacity');
await compare('x\n\n'.repeat(5001), 'capacity');
assert.equal(await compare('unfinished {{', 'bypass', { strict: false }, 'final'), 'indexed');
assert.equal(await compare('unfinished {{', 'bypass', undefined, 'streaming'), 'indexed');
await compare('# Title\n\nText', 'bypass', { limits: { maxSyntaxNodes: 1 } });
await compare('Text', 'bypass', { config: {} });
await compare('Text', 'bypass', { observer: {} });
await compare('Text', 'bypass', { embedding: {} });
for (const text of [
  '<theme name="default">\n\n' + control, '<!--note-->\n\n' + control,
  '<badge>a</badge> <badge>b</badge>  ', '<panel>\n[a][b]\n</panel>\n\n[b]: /b',
  '<badge>[a][b]</badge>\n\n[b]: /b', 'text <badge>[a][b]</badge>\n\n[b]: /b',
  '[a][b]\n\n[b]: /b\n\n[b]: /c "t {{ x }}"', '[a][b]\n\n~~~\n[b]: /b\n~~~',
  '[b]\n\n> [b]: /b', '> [a][b]\n\n[b]: /b', '- [a][b]\n\n[b]: /b',
  '| A | B |\n| - | - |\n| [a][b] | ok |\n\n[b]: /b',
  '<panel>\n    content\n</panel>', '<panel>\n    <number bind="n">\n</panel>',
  '<card>---</card>', '<!--a-->\r\nparagraph', 'x\r\n<badge>x</badge>',
  '<details open><summary>Test</summary>\n\n' + control + '\n</details>',
  'A[^n].\r\n\r\n[^n]: *footnote*', '<css>p { color: red }</css>', '<javascript>let n = 1</javascript>',
  '![alt](file.png "title")', '\\[x + 1\\]', '[link](https://example.com "title")',
]) await compare(text);

// Direct compilation is grammar-gated. Mutate controls independently to
// exercise defaults, reserved identifiers, ordering, scopes and diagnostics.
const knob = '<slider bind="rate" label="Rate" initial="2" min="0" max="8">';
for (const value of [
  '{{ "quoted" }}', '{{ "a }} b" }}', '{{ "a \\" b" }}', '{{ "x" }} {{ "y" }}', '{{ "a &amp; b" }}',
  '{{ "unterminated }}', '{{ count', 'prefix {{ "}}" }} suffix', '{{ "𠮷" }}',
]) {
  await compare('<input label="Name" initial="' + value + '">');
  await compare("<input label='Name' initial='" + value.replaceAll('"', "'") + "'>");
}
for (const body of ['Done', '已完成', 'A {{ rate }}.', 'Alpha {{ rate }} {{ rate * 2 }}',
  'Opening {{ "a }} b" }}', 'A {{ rate > 0 }}', 'A {{ rate < 0 }}', '{{ }}', 'A {{ rate',
  'Done ', '**Bold**', 'A &amp; B', 'A [text][id]', 'A <br> B', 'A * B', 'A www.site.com']) {
  for (const name of ['badge', 'alert', 'span', 'unknown']) {
    const pair = '<' + name + '>' + body + '</' + name + '>';
    await compare(knob + '\n\n' + pair + '\n\n[id]: /notes');
    await compare('<panel title="Test">\r\n' + pair + '\r\n</panel>');
  }
}
for (const value of ['0', '2', '1.25', '-0', '-1', '1000000', '01', '999999', '1e3', 'false', '{{ unknown }}']) {
  for (const prop of ['min', 'max', 'step', 'initial']) {
    await compare('<!-- reactive-md: local-draft-4 + macros -->\n\n<slider label="Rate" ' + prop + '="' + value + '">');
    await compare('<!-- header -->\n\n<number label="' + prop + '" ' + prop + '="' + value + '">');
  }
}
const card = [
  '<panel title="Inputs">', knob, '<input label="Place" bind="place" initial="Vienna">',
  '<toggle label="Enabled" initial="true" bind="enabled">',
  '<select label="Direction" initial="north" bind="direction">\n<option value="north">N</option>\n<option value="west">W</option>\n</select>',
  '<badge tone="success">Done</badge>', '<alert title="Room">Ready.</alert>', '</panel>',
  '<tabs>\n<tab label="Forecast">Result {{ rate * 4 }}</tab>\n<tab label="Details">Text</tab>\n</tabs>',
  '<table label="Measurements">\n| Test | Reading |\n| - | - |\n| Air | {{ rate + 1 }} |\n</table>',
  '<chart title="Output">\n| Place | Volume |\n| - | - |\n| Cell | 8 |\n</chart>',
  '<diagram label="Route">\n<node id="one" label="First">Begin</node>\n<node id="two" label="Last">End</node>\n<edge from="one" to="two">\n</diagram>',
  '<data-table label="Data" rows="{{ [4, 5] }}" key="{{ item }}" max-rows="8">\n<column label="Price" value="{{ item }}">\n</data-table>',
  '<plot label="Model" min="0" max="12">\n$$ y = x + 2 $$\n</plot>',
  '<validation when="{{ rate > 5 }}" fields="rate" message="Too hot">',
  'See [notes][ref].', '[ref]: /notes',
].join('\n\n');
// Force the compact subtree plan, including lexical and nonlexical IDs,
// sibling references, repeated attribute names, and source-offset shifts.
const manyControls = Array.from({ length: 60 }, (_, i) =>
  '<number label="Number ' + i + '" bind="field' + i + '" min="0" max="20" initial="5">').join('\n\n');
for (const join of ['\n\n', '\r\n\r\n']) {
  const long = [card, manyControls].join('\n\n').replaceAll('\n', join.slice(0, join.length / 2));
  await compare(long);
  const direct = await compileColdV3(wasm, long, undefined, 'final');
  assert.equal(direct.semanticRoute, 'direct');
  assert.equal(direct.stages.planned, 1);
  for (const mutated of [long.replace('min="0"', 'min="0" min="1"'), long.replace('label="Rate"', 'label=""'),
    long.replace('rate * 4', 'unknown * 4'), long.replace('max="20"', 'max="0"'),
    long.replace('field4"', 'field3"'), long.replace('min="0"', 'min="0" css="a"')]) await compare(mutated);
}
for (const text of [knob, card, card.replaceAll('\n', '\r\n')]) {
  await compare(text);
  const first = await compileColdV3(wasm, text, undefined, 'final');
  assert.equal(first.semanticRoute, 'direct');
  assert.equal(typeof first.stages.directMs, 'number', 'Expected direct semantics');
  assert.ok(first.result.ok);
  assert.ok(Object.isFrozen(first.result.document.componentDefinitions));
  assert.ok(first.result.document.componentDefinitions.every(item => Object.isFrozen(item.props)));
  const saved = structuredClone(first.result);
  first.result.document.nodes.length = 0;
  first.result.document.bindings.rate.initial = -1;
  assert.deepStrictEqual((await compileColdV3(wasm, text, undefined, 'final')).result, saved);
}
for (const field of card.matchAll(/ ([a-z-]+)="([^"]*)"/g)) {
  for (const raw of [undefined, '', 'name', '0', 'x', '{{ broken }}', 'constructor', 'true']) {
    const replacement = raw === undefined ? '' : ' ' + field[1] + '="' + raw + '"';
    await compare(card.slice(0, field.index) + replacement + card.slice(field.index + field[0].length));
  }
}
for (const tail of [knob, '<validation when="{{ rate }}" fields="rate" message="Bad">',
  '<plot min="0" max="3">\n$$ y = x + 2 $$\n</plot>\n\n'.repeat(102),
  '<validation when="{{ rate > 4 }}" fields="rate" message="Bad">\n\n'.repeat(101),
  '{{ rate + missing }}', '***broken', 'x **nested *markdown***.', '[日本語][ref]\n\n[ref]: /abc',
  '<if when="{{ false }}">\nText\n</if>', '<panel title="Test">\n<badge>Inline</badge>\n</panel>']) {
  await compare(knob + '\n\n' + tail);
}

for (const name of ['slider', 'number', 'counter', 'input', 'textarea', 'toggle', 'checkbox']) {
  for (const attrs of ['', ' initial="4"', ' min="1"', ' max="9"', ' initial="no"', ' initial="true"',
    ' min="1" max="8" initial="3"', ' min="3" max="1"', ' bind="x"', ' bind="rate"', ' bind="constructor"']) {
    await compare('<' + name + ' label="Rate"' + attrs + '>');
  }
}
for (const name of ['select', 'radio-group', 'choices']) {
  for (const attrs of ['', ' initial="one"', ' initial="missing"', ' bind="setting"']) {
    await compare('<' + name + ' label="Mode"' + attrs + '>\n<option value="one">First</option>\n</' + name + '>');
  }
}
for (const raw of ['<!-- reactive-md: local-draft-4 + macros -->\n\n' + knob,
  '<computed name="price" value="{{ 3 }}">\n\n{{ price }}', knob + '\n\n{{ missing }}']) {
  const cold = await compileColdV3(wasm, raw, undefined, 'final');
  assert.equal(cold.semanticRoute, 'shared');
  await compare(raw);
}
const staticRegion = Array.from({ length: 45 }, (_, i) => '普通段落 ' + i + ' 😀').join('\n\n');
for (const active of [control, '<computed name="dim" value="{{ 2 }}">\n\n{{ dim }}',
  '<if when="{{ true }}">\nVisible\n</if>', '{{ bad + }}', '$$ \\unknown $$', '<number label="One" bind="x">']) {
  await compare('<!-- reactive-md: local-draft-4 + macros -->\n\n' + staticRegion + '\n\n' + active + '\n\n' + staticRegion);
}
await compare('<if when="{{ true }}">\nVisible\n</if>\n\n' + staticRegion + '\n\n<else>\nHidden\n</else>');

// Exercise the same release corpus, syntax revisions and samples as the public compiler.
const root = fileURLToPath(new URL('../', import.meta.url));
// Expansion can remove definitions, splice calls, append private
// computations and leave large windows of untouched siblings in between.
{
  const head = '<!-- reactive-md: local-draft-4 + macros -->';
  const definition = '<macro name="sample" params="n">\n\n<computed name="double" value="{{n+n}}">\n\n{{ double }}\n\n</macro>';
  const use = '<use macro="sample" n="{{2}}">';
  const gap = ['before', '**rich**', '<badge>Test</badge>', '_after_'].join('\n\n');
  for (const entity of [definition, use, '<use macro="missing">', '{{ @macro:m1:arg:n }}',
    '<badge label="{{@macro:m1:arg:n}}">', '<badge css="color:red">X</badge>',
    '<badge action-id="sync">X</badge>', '<else>orphan</else>', '```reactive-md\nstate\n```',
    '<macro name="other">\n\n<use macro="other">\n\n</macro>',
    '<macro name="other">\n\n' + use + '\n\n</macro>', '<use macro="other">',
    '> ' + use, '<macro name="empty">\n\n</macro>', '<if test="{{ true }}">\n\n' + use + '\n\n</if>']) {
    await compare([head, gap, use, gap, entity, gap, definition, gap, use, gap].join('\n\n'));
    await compare([head, entity, gap, definition, gap, use].join('\n\n'));
  }
}

for (const title of ['Example', '**Example**', '{{ n }}', '**{{ n }}**', '编号 {{ n + 1 }}', '中文 & α', '😀', 'x-c'])
  for (const target of ['example', 'example-1', '3', '编号-4', 'missing'])
    await compare(['<const name="n" value="{{ 3 }}">', '# ' + title, '## ' + title,
      '<anchor id="' + target + '">', '<jump to="' + target + '">go</jump>'].join('\n\n'));

for (const file of ['tests/fixtures/compiler-v2-corpus.json', 'examples/conformance/local-draft-4.json']) {
  const corpus = JSON.parse(readFileSync(join(root, file), 'utf8'));
  for (const test of corpus.cases) {
    if (typeof test.source === 'string') await compare(test.source, undefined, test.options);
  }
}
function* documents(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git'].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* documents(path);
    else if (entry.isFile() && entry.name.endsWith('.reactive.md')) yield path;
  }
}
const examples = {};
const sharedExamples = [];
for (const file of [...documents(join(root, 'examples')), join(root, 'tests/browser/release-document.reactive.md')]) {
  const route = await compare(readFileSync(file, 'utf8'));
  examples[route] = (examples[route] ?? 0) + 1;
  if (route !== 'accepted') sharedExamples.push(relative(root, file));
}
console.log('Example documents:', examples);
console.log('Examples using the shared grammar:', sharedExamples);

// Exercise every ordered pair: the left line can change the meaning of
// a marker, even when the right line parses independently at the root.
const adjacentLines = [
  'a', 'x\u0000b', '\ufeff# T', '## t\t###', '##### ###', '## a   ###  ', 'a\t', 'b  ', '|  |', '==',
  '-', '+  ', '~', '1.', '2) x', '<br>', '<!-- x -->', '<panel>', '</panel>', '  # h',
  '    x', '[x]: /u', '[x]', '> x', '>> x', 'a ***b***', '---', '===', '{{1}}', 'a\u00a0',
  'a\v', '1. item', '- [x] foo', '<div>', '</div>', '>', 'a [b](url)', '- x', '    - x', '~~x~~',
  '\t# title', '\t', '***', ' a ', '\\', '____', '\u3000中文', '~~~', 'a | b', '--- | ---',
];
for (const left of adjacentLines) {
  for (const right of adjacentLines) await compare(left + '\n' + right);
}

// Combine adjacent blocks, including contexts where a new line can change
// the shape of the preceding paragraph.
let seed = 52103;
function pick(values) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return values[Math.floor(values.length * seed / 4294967296)];
}
const fragments = [
  'alpha', '**bold**', '# title ###', '##', '---', '  ', '', '😀', 'Hello {{ 42 }}', '<panel>',
  '</panel>', '### {{ 1 }}', 'A &amp; B', '~~~\ncode\n~~~', 'x \t', 'www.example.org', '中文',
  '> quote', '- item', 'Title\n===', '<badge>A</badge>', 'a | b', '<!--note-->', '$$ x $$',
];
for (let n = 0; n < 200; n++) {
  const text = Array.from({ length: 7 }, () => pick(fragments) + pick(['\n', '\r\n', '\r', '\n\n', ''])).join('');
  await compare(text);
}

// Matrix the new block forms against adjacent list, container, definition
// and header state. Include both physical newline widths in every case.
const variants = [
  '    a', '    content\n    two', '    a\n\n    b', '    ' + fence + 'hi', '    x\n    <input>',
  '> > x', '> > x\n> > y', '>> **bold**', '>>> hi ', '>> \x60code\x60', '[a][b]', '[b]',
  '[b][]', '![alt][b]', '[text](a~b "title")', '![text](a~b "title")', '[a][b] [b]',
  '[b]: /a', '[b]: /a\n[c]: /c', '[b]: /a "T"', '[a **bold**](foo)', 'a **bold** <badge>ok</badge>',
];
const wrappers = [
  s => s, s => '<panel>\n' + s + '\n</panel>', s => '# header\n' + s + '\n\nTail.',
  s => '## 😀\n\n' + s + '\n\n[b]: /b', s => s + '\n\n[b]: https://example.com',
  s => '[b]\n\n' + s, s => '[b]: /b\n\n' + s, s => '[a][b]\n\n' + s + '\n\n[b]: /b',
  s => '# Start\n\n' + s + '\n\nNext.', s => '- content\n' + s, s => '    line\n' + s,
  s => '<!-- reactive-md: local-draft-4 -->\n\n' + s,
];
for (const wrap of wrappers) for (const input of variants) {
  const source = wrap(input);
  await compare(source);
  await compare(source.replaceAll('\n', '\r\n'));
}

// In a list or a quote a definition does not start at a column-zero
// Rust block. It must never leak through the isolated inline fast path.
for (const use of ['[a][b]', '[b]', '![a][b]', '[b][]', '[b](foo)', '[a][b] [b]',
  'x **[b]**', '[b](img.png "title")', 'a [b](!)']) {
  for (const definition of ['- [b]: /url', '1. [b]: /url', ' > [b]: /url', '> [b]: /url',
    '  [b]: /url', '[b]: /x', '[b]: /x "abc"', '[b]: /x "t {{ foo }}"', '[b]: /x\n[bc]: /y',
    '[b]: /url\nnext', '~~~\n[b]: /url\n~~~', '    [b]: /url', '[b]: /a\n\n[b]: /b']) {
    await compare(use + '\n\n' + definition);
  }
}

// A reference edit can change an earlier block outside the edited window.
// Check against new V2 sessions to avoid sharing a stale incremental result.
for (const prefix of ['', '<theme name="default">\n\n']) {
  const original = prefix + '[a][ref]\n\n' + control + '\n\n[n][ref]\n\n[ref]: /abc';
  await compare(original, 'accepted');
  const retained = session.compileShared(original);
  const saved = structuredClone(retained);
  for (const change of [original.replace('[ref]:', '[other]:'), original,
    original.replace('/abc', '/xyz'), original.replace('[a][ref]', '[b][ref]'),
    original.replace('[ref]: /abc', ''), original]) {
    const fresh = createLocalCompileSession();
    try {
      assert.deepStrictEqual(session.compileShared(change), fresh.compileShared(change));
      comparisons++;
    } finally {
      fresh.dispose();
    }
  }
  assert.deepStrictEqual(retained, saved);
}

// Value-only edits keep the parser at its last materialized revision.
// Test that a subsequent structural edit diffs against that revision,
// including the error, undo and recovery paths. Keep all old outputs live.
function checkEdits(changes, options, phase = 'final') {
  const editor = createCompilerV3Session(wasm);
  const retained = [];
  let last;
  const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
  try {
    for (const source of changes) {
      const fresh = createLocalCompileSession();
      const expected = fresh.compileShared(source, options, phase, true);
      fresh.dispose();
      const actual = editor.compileShared(source, options, phase, true);
      assert.deepStrictEqual(actual, expected, 'live edit: ' + JSON.stringify(source.slice(0, 100)));
      if (last?.ok && actual.ok && editor.stats.mode !== 'cached') {
        const old = new Set(flatten(last.document.nodes));
        const reused = flatten(actual.document.nodes).filter(node => old.has(node)).length;
        assert.equal(editor.stats.sharedNodes, reused, 'reported shared node count');
      }
      retained.push([actual, structuredClone(actual)]);
      // Cached undo does not advance the parser's comparison baseline.
      if (editor.stats.mode !== 'cached') last = actual;
      comparisons++;
    }
    for (const [actual, saved] of retained) assert.deepStrictEqual(actual, saved);
    return editor.backendStats.presentationEdits;
  } finally {
    editor.dispose();
  }
}

// Rehydrate a serialized registry through the ordinary config reader.
// This also exercises migration from v1 without requiring a published SDK.
{
  const rating = {
    id: 'example/rating', name: 'rating', version: '1.0.0', protocol: 'reactive-md-component/v1',
    form: 'leaf', props: { label: { kind: 'string', required: true }, max: { kind: 'number', min: 1, max: 10 },
      locked: { kind: 'boolean', dynamic: true, default: false } },
    bindings: { value: { kind: 'number', family: 'number', bind: 'bind', initial: 'initial',
      initialRule: 'nearest-zero', constraints: { max: { prop: 'max' } } } },
    structure: { rule: 'none' }, capabilities: { interactive: true, static: true, ssr: true, offline: true },
  };
  const note = {
    id: 'example/note', name: 'note', version: '1.0.0', protocol: rating.protocol, form: 'container',
    props: { title: { kind: 'string' }, tone: { kind: 'enum', enum: ['info', 'warn'] },
      disabled: { kind: 'boolean', dynamic: true } },
    structure: { rule: 'any' }, capabilities: rating.capabilities,
  };
  function pluginOptions(...components) {
    const snapshot = readLocalCompileOptions({ config: { protocol: 'reactive-md-config/v1', components } });
    assert.ok(snapshot.ok, snapshot.message);
    const checked = readLocalCompileOptions({ config: structuredClone(snapshot.config) });
    assert.ok(checked.ok, checked.message);
    return { config: checked.config, strict: true, markdownBreaks: true };
  }
  const options = pluginOptions(rating, note);
  const input = '<rating bind="score" label="Score" max="5" initial="3">';
  const first = '# Rating\n\nIntroduction\n\n' + input + '\n\nResult {{ score }}';
  const label = first.replace('Score', 'Stars');
  const invalid = label.replace('bind="score"', 'bind="stars"');
  const nested = '<note title="Info">\n' + first + '\n</note>';
  await compare(first, 'accepted', options);
  await compare(nested, 'accepted', options);
  await compare('<note title="Info">Hello</note>', 'accepted', options);
  await compare(nested.replace('</note>', ''), 'projection', options);
  const chip = { ...note, name: 'chip', id: 'example/chip', form: 'inline' };
  const inline = pluginOptions(chip);
  await compare('<chip>word</chip>', 'accepted', inline);
  for (const tail of [' z', '  ', '<chip>again</chip>']) {
    await compare('<chip>word</chip>' + tail, 'projection', inline);
  }
  const raw = pluginOptions({ ...note, structure: { rule: 'raw-body' } });
  await compare('<note>\n{{ missing }}\n</note>', 'projection', raw);
  const registry = pluginOptions(rating, note, chip, {
    ...note, name: 'verbatim', id: 'example/verbatim', structure: { rule: 'raw-body' },
  });
  const bodies = [
    '<chip>word</chip>', 'x <chip>word</chip> z', '<chip>word</chip> z', '<chip>**word**</chip>',
    '<chip></chip>', '<chip>\nword\n</chip>', '<note title="Title">abc</note>', '<note title="Title">a  </note>',
    '<note title="Title"></note>', '<note title="Title">**word**</note>', '<note title="Title">\nvalue\n</note>',
    '<note title="Title">\n<chip>word</chip>\n</note>', '<rating bind="z" label="Value">',
    '<rating bind="z" label="Value"/>', '<rating>', '<rating></rating>',
    '<verbatim>\n{{ nope }}\n</verbatim>', '<verbatim>Body</verbatim>',
  ];
  for (const markdownBreaks of [true, false]) {
    const settings = { ...registry, markdownBreaks };
    for (const prefix of ['', 'a\n', 'a\n\n', '<!-- comment -->\n\n', '> ', '- ', '<note title="A">\n']) {
      for (const suffix of ['', '\nnext', '\n\nMore', '\n</note>']) {
        for (const body of bodies) await compare(prefix + body + suffix, undefined, settings, 'final');
      }
    }
  }
  await compare(first, 'bypass', { ...options, limits: { maxSyntaxNodes: 3 } });
  await compare(first, 'bypass', { ...options, strict: false }, 'final');
  assert.equal(checkEdits([first, label, invalid, label, first.replace('max="5"', 'max="7"')], options), 1);
  assert.equal(checkEdits([first, first.replace('Introduction', 'New text')], options), 1);
  assert.equal(checkEdits([first, label], { ...options, strict: false }), 0);
  assert.equal(checkEdits([first, label], { ...options, limits: { maxSyntaxNodes: 100 } }), 0);
  assert.equal(checkEdits([first, label], options, 'streaming'), 0);
  const demo = { ...options, enableCss: true, enableJavaScript: false, enableExtendedHtml: false };
  const sample = readFileSync(join(root, 'examples/component-package/sample/document.reactive.md'), 'utf8');
  assert.ok(reference.compile(sample, demo, 'final').ok, 'component package fixture');
  // A semantic edit must revalidate the affected binding, including
  // invalid revisions, while retaining unrelated authored blocks.
  for (const original of [sample, '<theme name="paper">\n\nIntro\n\n' + nested + '\n\nTail']) {
    const editor = createCompilerV3Session(wasm);
    const saved = editor.compileShared(original, demo, 'final');
    const copy = structuredClone(saved);
    const limit = original.replace('max="5"', 'max="7"');
    const initial = limit.replace('initial="3"', 'initial="6"');
    const broken = initial.replace('bind="score"', 'bind="stars"');
    const repaired = broken.replace('{{ score }}', '{{ stars * 2 }}');
    for (const source of [limit, initial, broken, repaired]) {
      reference.clear();
      const expected = reference.compileShared(source, demo, 'final');
      assert.equal(expected.ok, source !== broken);
      assert.deepStrictEqual(editor.compileShared(source, demo, 'final', true), expected);
      assert.equal(editor.stats.compiledBlocks, 1, 'reparse only the enclosing container');
      assert.ok(editor.stats.reusedBlocks > 0 && editor.stats.compiledCharacters < source.length);
      assert.equal(editor.backendStats.presentationEdits, 0);
      comparisons++;
    }
    assert.deepStrictEqual(saved, copy);
    editor.dispose();
  }
  for (const newline of ['\n', '\r\n']) {
    const start = sample.replace(/\r?\n/g, newline);
    const trace = [start];
    function edit(from, to) {
      const next = trace.at(-1).replace(from, to);
      assert.notEqual(next, trace.at(-1), from);
      trace.push(next);
    }
    let title = 'Component package sample';
    for (const char of '你好连续编辑🎯') {
      edit(title, title + char);
      title += char;
    }
    edit('🎯', '焦点');
    edit('Current score', '当前评分');
    edit('当前评分', '当前得分');
    edit('label="Score"', 'label="满意度"');
    edit('max="5"', 'max="7"');
    edit('{{ score }}', '{{ missing }}');
    edit('{{ missing }}', '{{ score * 2 }}');
    edit('</note>', '');
    trace.push(trace.at(-2), start);
    assert.equal(checkEdits(trace, demo), 11, 'nested plugin presentation edits');
  }
  const prose = nested.replace('Introduction', '笔记正文');
  assert.equal(checkEdits([nested, prose, prose.replace('笔记正文', '**加粗**')], demo), 1);
  const styled = nested.replace('Introduction', 'Before **word** after');
  assert.equal(checkEdits([styled, styled.replace('word', '加粗')], demo), 1);
  assert.equal(checkEdits([sample, sample.replace('Current score: ', 'Current score:')], demo), 0);
  assert.equal(checkEdits([sample, sample.replace('Current score: ', '2. ')], demo), 0);
  assert.equal(checkEdits([nested, nested.replace('Introduction', '# Heading')], demo), 0);
  assert.equal(checkEdits([nested, nested.replace('Rating', 'Heading')], demo), 0);
  assert.equal(checkEdits([nested, nested.replace('Introduction', '2. item')], demo), 0);
  const constrained = pluginOptions({ ...rating, props: { ...rating.props,
    label: { kind: 'string', pattern: '^Score$' } } });
  assert.equal(checkEdits([first, label, first], constrained), 0);
  const navigation = pluginOptions({
    ...note, name: 'nav-link', id: 'example/nav-link', form: 'leaf', structure: { rule: 'none' },
    props: { dest: { kind: 'string', required: true, static: true } },
    rules: [{ kind: 'navigation', target: 'dest' }],
  }, {
    ...note, name: 'bookmark', id: 'example/bookmark', form: 'leaf', structure: { rule: 'none' },
    props: { slug: { kind: 'string', required: true, static: true } },
    rules: [{ kind: 'anchor', id: 'slug' }],
  });
  const link = '# Intro\n\n<nav-link dest="intro">';
  checkEdits([link, link.replace('Intro', 'Other'), link], navigation);
  const bookmark = '# Intro\n\n<bookmark slug="other">';
  checkEdits([bookmark, bookmark.replace('Intro', 'Other'), bookmark], navigation);
  session.clear();
  for (const config of [options, constrained, pluginOptions(note), options]) {
    reference.clear();
    const expected = reference.compileShared(label, config);
    assert.deepStrictEqual(session.compileShared(label, config), expected);
    assert.equal(expected.diagnostics.length === 0, config === options);
    comparisons++;
  }
}

// A local syntax boundary should not discard the remainder of the Wasm arena.
for (const nl of ['\n', '\r\n']) {
  const wrap = middle => ['# Before 🎯', '', '<number bind="n" initial="2">', '',
    middle, '', '# After', '', 'Final {{ n }}'].join('\n').replaceAll('\n', nl);
  const islands = [
    ['<p id="note">hello {{ n }}</p>', 'html'],
    ['Lead <strong>stays strong</strong> and <u>underlined</u>.', 'html'],
    ['<div>\n\n**Inside**\n\n</div>', 'html'],
    ['<details open>\n<summary>Details</summary>\n\n**Body**\n</details>', 'html'],
    ['<pre><code>&lt;span&gt;</code></pre>', 'html'],
    ['<p>Bad \\(\\notacommand\\)</p>', 'html'],
    ['<table>\n<tr><td>\\(x^2\\)</td><td>{{ n }}</td></tr>\n</table>', 'html'],
    ['<p>First</p>\n\n<strong>Second</strong>', 'html'],
    ['Text\n- first\n- second', 'context'],
    ['Text\n- first\n\n- second', 'context'],
    ['Text\n1. first\n\n2. second', 'context'],
    ['Text\n> first\n\n> second', 'context'],
    ['Text\n> blockquote', 'context'],
  ];
  for (const [fragment, reason] of islands) {
    const text = wrap(fragment);
    await compare(text, 'accepted');
    assert.equal(session.stats.route, 'rust-hybrid');
    assert.equal(session.stats.syntaxFallback, undefined);
    const spans = session.backendStats.fallbackRegions;
    assert.equal(spans[0].reason, reason);
    assert.equal(session.stats.fallbackCodeUnits, spans.reduce((n, s) => n + s.end - s.start, 0));
    assert.ok(spans.every(span => span.start > 0 && span.end < text.length));
    checkEdits([wrap('Plain'), text, text.replace('After', 'Afterwards'), wrap('Plain'), text]);
  }

  for (const [body, types] of [
    ['body\n___', ['paragraph', 'thematicBreak']],
    ['body\n* * *', ['paragraph', 'thematicBreak']],
    ['body\n- - -', ['paragraph', 'thematicBreak']],
    ['body\n---', ['heading']],
  ]) {
    const text = body.replaceAll('\n', nl);
    await compare(text, 'accepted');
    assert.equal(session.stats.route, 'rust-blocks');
    assert.deepEqual(session.compileShared(text).document.nodes.map(n => n.type), types);
  }
  const fenced = ['Start', '', fence + 'js', 'body', '</div>', '', ''].join(nl);
  await compare(fenced, 'accepted');
  assert.equal(session.stats.route, 'rust-hybrid');
  assert.equal(session.backendStats.fallbackRegions[0].end, fenced.length);

  // Rejected, nonlocal, and policy-sensitive input still uses the oracle.
  const referenceMarkup = wrap('<p>[Link][ref]</p>') + nl + nl + '[ref]: /dest';
  for (const source of [
    wrap('<p onclick="run()">Unsafe attribute</p>'),
    wrap('<a href="javascript:example">Unsafe URL</a>'),
    wrap('<div>\n\n<pre>\n</div>'),
    referenceMarkup,
  ]) {
    await compare(source);
    assert.notEqual(session.stats.route, 'rust-hybrid');
    assert.ok(session.stats.syntaxFallback || session.stats.route === 'rust-blocks');
  }
  const malformed = wrap('unfinished {{');
  await compare(malformed, 'context');
  assert.equal(session.stats.syntaxFallback.reason, 'context');
  assert.equal(session.stats.syntaxFallback.offset, malformed.indexOf('unfinished'));
  assert.equal(session.stats.fallbackReason, undefined);
}

for (const newline of ['\n', '\r\n']) {
  const wrap = block => ['# Title 🎯', '', block, '', 'After'].join('\n').replaceAll('\n', newline);
  const nested = wrap('- first\n  1. [x] task\n     - child\n  2. next\n- last');
  await compare(nested, 'accepted');
  assert.equal(session.stats.route, 'rust-blocks');
  const loose = '- item\n\n  next paragraph\n\n- last';
  const quote = '> simple\n>> nested';
  const hybrid = wrap(loose + '\n\n' + quote);
  await compare(hybrid, 'accepted');
  assert.equal(session.stats.route, 'rust-hybrid');
  const regions = session.backendStats.fallbackRegions;
  assert.deepEqual(regions.map(r => r.reason), ['list', 'quote']);
  assert.deepEqual(regions.map(r => hybrid.slice(r.start, r.end)), [loose, quote].map(t => t.replaceAll('\n', newline)));
  assert.equal(session.backendStats.fallbackCodeUnits, regions.reduce((n, r) => n + r.end - r.start, 0));
  for (const block of ['  - c\n\n- end', '- a\n  2. continuation', '| a | b |\n| --- | --- |\n| x |', 'a | b\n--- | ---\nx | y',
    '  indented', '- a\n\n  {{ 1 + 2 }}', '- a\n\n  {{ missing }}']) {
    await compare(wrap(block), 'accepted');
    assert.equal(session.stats.route, 'rust-hybrid');
  }
  await compare([control, '- a', '', '    {{ count }}', '', 'After'].join(newline));
  await compare(wrap('- [a][ref]\n\n  next\n\n[ref]: /url'));
  await compare(wrap('- a\n\n  next'), undefined, { strict: false });
  checkEdits([nested, nested.replace('child', 'leaf 🎮'), hybrid, hybrid.replace('next', 'new'), nested]);
  const prefix = '    code' + newline.repeat(2);
  await compare(prefix + '2. x', 'context');
  await compare('    x' + newline + '2) x', 'context');
  await compare(prefix + 'Plain text', 'accepted');
  checkEdits(['', '2', '2.', '2. ', '2. x', '1. x', '2) x', '    next', '2) x', 'Text']
    .map(tail => prefix + tail));
  const source = [
    '# Budget {{ n }}', '', '<panel title="Head">', '', '<slider bind="n" label="Gain" initial="3" min="0" max="10">',
    '', '</panel>', '', 'One', '', 'Two', '', '[go][link]', '', '[link]: /a',
  ].join(newline);
  const title = source.replace('Budget', '预算');
  const label = title.replace('Gain', '阻尼系数');
  const value = label.replace('initial="3"', 'initial="4"');
  const ref = value.replace('[link]: /a', '[link]: /b');
  const reordered = ref.replace('One' + newline.repeat(2) + 'Two', 'Two' + newline.repeat(2) + 'One');
  const changed = reordered.replace('n }}', 'n * 3 }}');
  checkEdits([source, title, label, value, ref, reordered, changed, changed.replace('n * 3', 'bad'),
    changed, changed.replace('n * 3', 'n + 9'), source, source.replace('One', '输入法'),
    source.replace('One', '输\u0301入'), source.replace('One', '输入📚'), source.replace('One', '### New'),
    source.replace('One', ''), source]);
  assert.equal(checkEdits([source, title, label, value], { strict: false }), 0);
  assert.equal(checkEdits([source, title, label, value], { strict: true, sourcePhase: 'final' }), 2);
  checkEdits([source, title, label, value], { limits: { maxSyntaxNodes: 4 } });
  assert.equal(checkEdits([source, title, source], undefined, 'streaming'), 0);
}

for (const ending of ['[a]: /x "ok"-', 'A [missing][ref]', 'Read https://example.com', 'Plain']) {
  const first = '# Words\n\n' + control + '\n\n' + ending;
  const next = first + '\n\n## Added\n\nLater';
  checkEdits([first, next, next + '\n\nNew words.', next, next + '\n\n[ref]: /changed', first]);
}
const widthTrace = ['# Alpha', '# Alphaa', '# Alphab', '# Alphc', '# Alphcd', '# Q', '# Alphxy', '# Title'];
assert.equal(checkEdits(widthTrace.map(text => text + '\n\nEnd.\n\n' + control)), widthTrace.length - 1);
checkEdits(['1', '1.', '1. item', 'One.', 'One letter.', 'One.', '📚', '👨‍👩‍👦', '👨', 'One.']);
const mixedProse = 'A **local** paragraph with *more* text.\n\n' + control + '\n\nValue {{ count }} here.';
checkEdits([mixedProse, mixedProse.replace('local', 'field'), mixedProse.replace('local', '互动文档'),
  mixedProse.replace('local', '词'), mixedProse.replace('more', 'shared'), mixedProse.replace('Value', 'Results'),
  mixedProse.replace('Value', '数值'), mixedProse.replace('here.', 'over here.'), mixedProse.replace('count }}', 'other }}')]);
const nav = '# Intro\n\n## Other\n\n<anchor id="end">\n\n<jump to="intro">Read</jump>';
checkEdits([nav, nav.replace('Other', 'Longer'), nav.replace('Other', 'End'),
  nav, nav.replace('Intro', 'Gone'), nav, nav.replace('Other', 'Intro'), nav.replace('Other', 'Intro Again')]);
const reactiveTable = '<slider bind="n" label="Value" initial="2">\n\n<table label="Totals">\n'
  + '| Key | Total |\n| --- | --- |\n| First | {{ n }} |\n| Second | {{ n * 2 }} |\n</table>';
for (const newline of ['\n', '\r\n']) {
  const original = ('[Read][ref]\n\n' + reactiveTable + '\n\n[ref]: /page').replaceAll('\n', newline);
  await compare(original, 'accepted');
  for (const expr of ['n + 2', 'missing', 'n * 4']) {
    const source = original.replace('n * 2', expr);
    reference.clear();
    assert.deepStrictEqual(session.compileShared(source), reference.compileShared(source));
    assert.equal(session.stats.compiledCharacters, `| Second | {{ ${expr} }} |`.length);
    assert.equal(session.stats.compiledBlocks, 1);
    comparisons++;
  }
  const next = original.replace('n * 2', 'n * 4');
  const heading = '# Report' + newline.repeat(2) + original;
  const editedTitle = heading.replace('Report', 'Report📊');
  const editedLabel = editedTitle.replace('label="Value"', 'label="Count"');
  const formula = editedLabel.replace('n * 2', 'n + 100');
  session.clear();
  for (const source of [heading, editedTitle, editedLabel, formula]) {
    reference.clear();
    assert.deepStrictEqual(session.compileShared(source), reference.compileShared(source));
    comparisons++;
  }
  assert.equal(session.stats.compiledCharacters, '| Second | {{ n + 100 }} |'.length);
  assert.equal(session.stats.compiledBlocks, 1);
  const beforeLink = session.backendStats;
  const newLink = formula.replace('/page', '/new-page');
  reference.clear();
  assert.deepStrictEqual(session.compileShared(newLink), reference.compileShared(newLink));
  // A valid definition edit updates one presentation block without crossing
  // the Wasm boundary. Demand actual reuse, not just equal output.
  assert.equal(session.stats.backend, 'v3');
  assert.equal(session.stats.route, 'presentation');
  assert.equal(session.stats.mode, 'incremental');
  assert.equal(session.stats.compiledBlocks, 1);
  assert.equal(session.stats.compiledCharacters, '[ref]: /new-page'.length);
  assert.ok(session.stats.reusedBlocks > 0);
  assert.equal(session.stats.reusedBlocks, session.stats.totalBlocks - 1);
  assert.equal(session.backendStats.presentationEdits, beforeLink.presentationEdits + 1);
  assert.equal(session.backendStats.reusedRecords, beforeLink.reusedRecords);
  assert.equal(session.backendStats.transferredCodeUnits, beforeLink.transferredCodeUnits);
  comparisons++;

  // Removing the entire definition forces Rust to catch up with the edits
  // above. Retain the sparse-transfer and Rust record reuse checks.
  const removed = newLink.replace('[ref]: /new-page', '');
  reference.clear();
  assert.deepStrictEqual(session.compileShared(removed), reference.compileShared(removed));
  assert.equal(session.stats.route, 'rust-blocks');
  assert.ok(session.backendStats.reusedRecords > beforeLink.reusedRecords);
  const transferred = session.backendStats.transferredCodeUnits - beforeLink.transferredCodeUnits;
  assert.ok(transferred > 0 && transferred <= 20, 'replay only the sparse edits');
  comparisons++;
  checkEdits([original, next, next.replace('/page', '/next'), next.replace('Second', '[Read][ref]'),
    next.replace('[ref]:', '[other]:'), next.replace('Second', 'Extra | Second'), original]);
}
checkEdits([reactiveTable, reactiveTable.replace('First', '第一行'), reactiveTable.replace('First', '中'),
  reactiveTable.replace('First', '重新输入'), reactiveTable.replace('Key', 'Total'), reactiveTable,
  reactiveTable.replace('First', '[link](/x)'), reactiveTable.replace('Second', 'Second Longer'),
  reactiveTable.replace('n * 2', 'n * 3'), reactiveTable.replace('n * 2', 'missing'), reactiveTable]);
checkEdits(['Plain', 'Rewritten', 'Mixed Words', '1. list', 'Plain', '# Heading', '# Headings', '# Heading\n\nText']);
checkEdits(['# A\n\n# A\n\n<jump to="a-1">Go</jump>', '# B\n\n# A\n\n<jump to="a-1">Go</jump>']);

// Edit the Rust revision through the ordinary session entry, including
// recovery after a transient invalid expression and undo.
const source = '# Intro\n\n' + component + '\n\nMiddle.\n\nEnd.\n\nLast.';
await compare(source, 'accepted');
const snapshot = session.compileShared(source);
assert.equal(snapshot.ok, true);
const saved = structuredClone(snapshot);
const first = session.backendStats;
for (const change of ['MidXdle.', 'Mid\n\ndle.', 'Middle.', 'Middle {{ 1 + }}', 'Middle.', 'Middl.']) {
  const updated = source.replace('Middle.', change);
  const actual = session.compileShared(updated);
  assert.deepStrictEqual(actual, reference.compileShared(updated));
  assert.equal(actual.ok, !change.includes('{{'));
  assert.equal(session.stats.mode, reference.stats.mode);
  if (change === 'MidXdle.') assert.ok(session.stats.reusedBlocks > 0);
  if (change === 'Middl.') assert.equal(session.stats.mode, 'incremental');
  assert.equal(session.backendStats.accepted, first.accepted);
  comparisons++;
}
// Whole-document coordinates and declaration metadata must not be shared
// with mutable publications when the checkpoint path skips the node copy.
const declarations = [
  '<computed name="twice" value="{{ count * 2 }}">', '', control, '', 'Total {{ twice }}',
].join('\n');
checkEdits([declarations, declarations.replace('* 2', '* 3'), declarations.replace('count * 2', 'oops'),
  declarations.replace('twice', 'newTotal').replace('twice', 'newTotal'), declarations]);
const isolated = createCompilerV3Session(wasm);
const checkpoint = isolated.compileShared(declarations, undefined, 'final', true);
assert.ok(checkpoint.ok && checkpoint.document.nodes.length);
assert.ok(checkpoint.document.nodes.every(node => !node.attrs || Object.getPrototypeOf(node.attrs) === Object.prototype));
for (const metric of ['assemblyMs', 'transferMs', 'scanMs', 'projectionMs', 'publicationMs']) {
  assert.ok(isolated.stats.stages[metric] >= 0, metric);
}
const independent = isolated.compile(declarations);
independent.document.nodes[0].attrs.label = 'modified';
assert.equal(checkpoint.document.nodes[0].attrs.label, 'Count');
isolated.dispose();
const copy = session.compile(source);
copy.document.nodes.length = 0;
assert.ok(session.compileShared(source).document.nodes.length > 0);
const second = createCompilerV3Session(wasm);
assert.ok(second.compileShared('Independent').ok);
assert.equal(second.backendStats.accepted, 1);
second.dispose();
assert.throws(() => second.compile('Independent'), /disposed/);
assert.equal(session.backendStats.accepted, first.accepted);
for (const path of process.argv.slice(2)) {
  const text = readFileSync(path, 'utf8');
  console.log(path, text.length, await compare(text));
}
const totals = session.backendStats;
session.dispose();
reference.dispose();
assert.deepStrictEqual(structuredClone(snapshot), saved);
console.log('V3 differential checks:', comparisons, totals);
if (sdk) {
  assert.ok(routes['rust-blocks'] && routes['rust-index']);
  console.log('Public synchronous one-shot vs explicit JS:', routes);
}

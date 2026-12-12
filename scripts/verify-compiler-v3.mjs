import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileColdV3 } from '../artifacts/compiler-v3/compiler-v3-cold.js';
import { createLocalCompileSession } from '../artifacts/compiler-v3/compiler-v2.js';
import { createCompilerV3Session } from '../artifacts/compiler-v3/compiler-v3.js';

const binary = readFileSync(new URL('../artifacts/compiler-v3/compiler-v3.wasm', import.meta.url));
const wasm = new WebAssembly.Module(binary);
const session = createCompilerV3Session(wasm);
const reference = createLocalCompileSession();
const control = '<number bind="count" label="Count" initial="2">';
const component = '<panel title="Example">\n\n' + control + '\n\n## Results\nTotal {{ count + 1 }}.\n</panel>  ';
const fence = '\x60\x60\x60';
let comparisons = 0;

async function compare(source, route, options, phase) {
  session.clear();
  reference.clear();
  const before = session.backendStats;
  const actual = session.compileShared(source, options, phase);
  const expected = reference.compileShared(source, options, phase);
  const label = JSON.stringify(source.slice(0, 80));
  assert.deepStrictEqual(actual, expected, label);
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
await compare(fence + 'js\nbody', 'fence');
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

// Exercise the same release corpus, syntax revisions and samples as the public compiler.
const root = fileURLToPath(new URL('../', import.meta.url));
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
session.clear();
session.dispose();
reference.dispose();
assert.deepStrictEqual(structuredClone(snapshot), saved);
console.log('V3 differential checks:', comparisons, session.backendStats);

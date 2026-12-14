import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createCandidate } from './candidate.mjs';
import * as host from '../../artifacts/p4-rust/experiment-host.mjs';

const output = 'artifacts/p4-rust/';
const binary = readFileSync(output + 'experiments.wasm');
const candidate = createCandidate(new WebAssembly.Module(binary));
const fixture = JSON.parse(readFileSync('tests/fixtures/p4-document-expressions.json'));
const invalid = createCandidate(new WebAssembly.Module(readFileSync('compiler-v3/prebuilt.wasm')));
const results = { expressions: 0, inline: {}, tags: 0 };

function postfix(ast) {
  switch (ast.kind) {
    case 'literal': return [[11, ast.value, 0]];
    case 'reference': return [[10, ast.name, 0]];
    case 'unary': return [...postfix(ast.operand), [12, ast.operator, 0]];
    case 'binary': return [...postfix(ast.left), ...postfix(ast.right), [13, ast.operator, 0]];
    case 'call': return [...ast.args.flatMap(postfix), [14, ast.name, ast.args.length]];
    default: assert.fail(ast.kind);
  }
}

const unary = 'amount * (1 - rate / 100)';
const names = candidate.parseExpressionRecords(unary).references.map(ref => ref.name);
assert.deepEqual(names.filter(name => name !== 'amount'), ['rate']);
assert.equal(invalid.lex('1+2'), undefined);
assert.equal(invalid.tag('<panel>'), undefined);
assert.equal(invalid.inline('text', 0, 4), undefined);
assert.equal(candidate.lex('1e999'), undefined);
assert.equal(candidate.lex('('.repeat(102) + '1' + ')'.repeat(102)), undefined);
assert.equal(candidate.lex('a'.repeat(65_537)), undefined);
for (const sample of fixture.calls) {
  const { expression, name, args, references } = sample;
  const parsed = candidate.parseExpressionRecords(expression);
  assert.ok(parsed, expression);
  assert.deepEqual(parsed.tokens, host.p4Lex(expression));
  assert.deepEqual(candidate.call(expression), host.scanDocumentCall(expression));
  if (name) {
    const call = candidate.call(expression);
    assert.deepEqual([call.start, call.nameEnd], name);
    assert.deepEqual([call.start, call.close + 1], sample.range);
    assert.deepEqual(call.args.map(arg => [arg.start, arg.end]), args);
    assert.deepEqual(parsed.references, references);
  }
}

let seed = 0x6e292a4f;
function next(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
function generate(depth) {
  if (depth === 0) return ['price', 'rate', 'discounted', '4.5', '.9e+2', '100'][next(6)];
  const child = () => generate(depth-1);
  switch (next(6)) {
    case 0: return '-' + child();
    case 1: return 'min(' + child() + ', ' + child() + ')';
    case 2: return '(' + child() + ')';
    default: return child() + ' ' + '+-*/%'[next(5)] + ' ' + child();
  }
}
for (const expression of [unary, fixture.offer.functions[0].body, 'price/2/5', '-price + 2 * 3',
  ...Array.from({ length: 512 }, () => generate(4))]) {
  const result = candidate.parseExpressionRecords(expression);
  const parser = new host.Parser(expression);
  const tree = parser.parse();
  assert.deepEqual(result.tokens, host.p4Lex(expression));
  assert.deepEqual(result.postfix.map(([op, value, extra]) => [op, op === 11 ? Number(value) : value, extra]),
    postfix(tree), expression);
  assert.deepEqual([...new Set(result.references.map(r => r.name))], parser.dependencies);
  results.expressions++;
}

const tick = String.fromCharCode(96);
const groups = {
  escape: ['\\*', 'a\\_b', '\\#', '\\$5', '\\[ref]', '\\&', '\\' + tick, '\\*\\*'],
  code: [tick + ' x ' + tick, tick.repeat(2) + 'a' + tick + 'b' + tick.repeat(2), tick + 'open', tick + '   ' + tick],
  interpolation: ['{{ rate * 2 }}', '{{ "}}" + "🧾" }}', '{{ rate', '{{ }}', '{{ "x" }}~', '{{ "a\\\"b" }}'],
  link: ['[link](https://example.org)', '[A 2](/a-2)', '[中文](url)', '[a](x "t")', '![img](z)', '[a][id]'],
  math: ['$x+y$', '\\(x_0\\)', '$3.00 and $', '$x$2', '$$x$$', '$unterminated', '$x_y$', '$x$~'],
  context: ['**bold**', '<panel>', '&amp;', 'www.example.org', 'a@b.com', 'line\r\nbreak', '\ud800', '🧾 中文'],
};
function checkInline(text, group) {
  const bucket = results.inline[group] ??= { hits: 0, fallback: 0 };
  for (const gfm of [false, true]) {
    const options = { isolated: true, gfm };
    const actual = candidate.inline(text, 0, text.length);
    if (actual === undefined) { bucket.fallback++; continue; }
    assert.deepEqual(actual, host.parseInline(text, 0, text.length, options), JSON.stringify(text));
    bucket.hits++;
  }
}
for (const [group, items] of Object.entries(groups)) {
  for (const item of items) checkInline('中文🧾 ' + item + ' 尾', group);
}
const fragments = Object.values(groups).flat();
for (let i = 0; i < 600; i++) {
  checkInline(Array.from({ length: next(4) + 1 }, () => fragments[next(fragments.length)]).join(''), 'combined');
}
for (const text of ['<panel>', '</panel>', '<discount-selector initial="15" state-key="quote">',
  '<x bind="rate" value="{{ f("x", 2) }}">', '<card title="🧾" muted>', '<tag attr="" />', '<a id id>',
  '<a x="&lt;">', '<a>tail', '<card', '</panel', '<a foo-bar="1">', '<a->', '<tag t="bad>']) {
  for (const allowTail of [true,false]) {
    const actual = candidate.tag(text, allowTail);
    if (!actual) continue;
    assert.deepEqual(actual, host.componentTag(text, allowTail));
    results.tags++;
  }
}
const boundaries = ['<panel>', '<card>', '</card>', '</panel>'].map(text => candidate.tag(text));
assert.deepEqual(candidate.pairs(boundaries), [[1, 2, 1], [0, 3, 0]]);
assert.equal(candidate.pairs(boundaries.slice(0,-1)), undefined);
assert.equal(candidate.pairs([...boundaries.slice(0,2), ...boundaries.slice(2).reverse()]), undefined);
assert.deepEqual(candidate.pairs(boundaries), [[1, 2, 1], [0, 3, 0]]);
results.resources = candidate.stats();
writeFileSync(output + 'records.json', JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results));

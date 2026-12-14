import { readFileSync } from 'node:fs';
import { nestedSelectorTrace, discountSource } from '../../tests/fixtures/p4-nested-selector.mjs';
import * as host from '../../artifacts/p4-rust/experiment-host.mjs';

export const fixture = JSON.parse(readFileSync('tests/fixtures/p4-document-expressions.json'));
const contract = offer => ({ documentExpressions: host.negotiateLocalDocumentExpressions(offer) });
const single = contract({
  target: 'document', protocols: ['reactive-md-document-expressions/v1'], sdkRange: '^0.7.0',
  functions: [{ name: 'subtotal', version: '1.0.0', parameter: { name: 'amount', kind: 'number' },
    dependencies: [{ name: 'rate', kind: 'number' }], result: 'number', body: 'amount * (1 - rate / 100)' }],
});
const controls = fixture.source.slice(0, fixture.source.indexOf('<computed'));
const one = controls + '\r\n单参数 🧾 {{ subtotal(price) }}';
const multi = contract(fixture.offer);
const plugin = { config: host.createLocalConfig({ components: [host.discountSelector] }) };

const row = (kind, source) => ({ kind, source });
function singleEdits(source, before, after) {
  const from = source.indexOf(before);
  if (from < 0) throw Error('Missing marker: ' + before);
  const rows = [row('open', source)];
  const edit = text => source.slice(0, from) + text + source.slice(from + before.length);
  for (let i = before.length - 1; i >= 0; i--) rows.push(row('backspace', edit(before.slice(0, i))));
  for (let i = 1; i <= after.length; i++) rows.push(row('input', edit(after.slice(0, i))));
  return [...rows, ...rows.slice(0, -1).reverse().map(item => row('undo', item.source))];
}

const tick = String.fromCharCode(96);
const article = Array.from({ length: 96 }, (_, i) => [
  '## 报价 🧾 ' + i, '中文 \\* ' + tick + 'a < b' + tick +
    ' [link](https://example.org) $x+y$ {{ rate * ' + (i+1) + ' }}.',
].join('\r\n\r\n')).join('\r\n\r\n');
const arithmetic = Array.from({ length: 80 }, (_, i) =>
  'Quote ' + i + ': {{ discount(price + ' + (i+1) + ', rate) }}').join('\r\n\r\n');
export const longFunctions = fixture.source + '\r\n\r\n' + arithmetic;
export const longInline = controls + '\r\n' + article;
export const cases = [
  { name: 'single', options: single, rows: singleEdits(one, 'subtotal(price)', 'subtotal(price + 2)') },
  { name: 'multi', options: multi, rows: singleEdits(fixture.source, 'price, rate', 'price + 1, rate') },
  { name: 'slots', options: multi, rows: fixture.calls.map(({ expression, error }) =>
    row(error ?? 'valid', controls + '\r\n报价 🧾 {{ ' + expression + ' }}')) },
  { name: 'repeated-calls', options: multi, rows: [row('open', longFunctions),
    row('semantic', longFunctions.replace('price + 2,', 'price + 200,')), row('undo', longFunctions)] },
  { name: 'inline', options: {}, rows: singleEdits(longInline, '[link]', '[new]') },
  { name: 'selector', options: plugin, rows: nestedSelectorTrace.map(([kind, source]) => row(kind, source)) },
  { name: 'plugin-price', options: plugin, rows: [row('open', discountSource),
    row('edit', discountSource.replace('initial="15"', 'initial="20"')), row('undo', discountSource)] },
];
export const benchmarks = {
  r1: { options: multi, source: longFunctions, marker: 'price + 2,', replace: i => 'price + ' + (i+700) + ',' },
  r2: { options: {}, source: longInline, marker: '[link]', replace: i => '[link ' + (i+700) + ']' },
};

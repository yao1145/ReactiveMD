import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { compileExpression, MAX_LOCAL_ARRAY_LENGTH, MAX_LOCAL_DATA_TABLE_ROWS } from '../../artifacts/p4-rust/experiment-host.mjs';

const output = 'artifacts/p4-rust/';
const binary = readFileSync(output + 'batch.wasm');
const api = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports;
assert.equal(api.version(), 1);
const formula = compileExpression('price * (1 - rate / 100)');
const max = columns => columns === 1 ? MAX_LOCAL_ARRAY_LENGTH : MAX_LOCAL_DATA_TABLE_ROWS;
const budget = { code: 'expression-budget', row: null };
const empty = (columns, n) => n > max(columns) ? budget : [];
function interpreter(prices, rates, columns) {
  if (!prices.length || prices.length > max(columns)) return empty(columns, prices.length);
  const result = new Array(prices.length);
  for (let i = 0; i < prices.length; i++) {
    try { result[i] = formula.evaluate({ price: prices[i], rate: columns === 1 ? rates : rates[i] }); }
    catch (error) { return { code: error.code, row: i }; }
  }
  return result;
}

// Separating a specialized JS control from the normal evaluator prevents
// crediting Rust for eliminating dynamic lookup and AST interpretation.
function numeric(prices, rates, columns) {
  if (!prices.length || prices.length > max(columns)) return empty(columns, prices.length);
  const result = new Array(prices.length);
  for (let i = 0; i < prices.length; i++) {
    const price = prices[i], rate = columns === 1 ? rates : rates[i];
    if (!Number.isFinite(price) || !Number.isFinite(rate)) return { code: 'expression-value', row: i };
    const total = price * (1 - rate / 100);
    if (!Number.isFinite(total)) return { code: 'expression-number', row: i };
    result[i] = total;
  }
  return result;
}
function rust(prices, rates, columns) {
  const n = prices.length;
  if (!n || n > max(columns)) return empty(columns, n);
  const address = api.prepare(n, columns);
  if (!address) return budget;
  const view = new Float64Array(api.memory.buffer, address, n * columns);
  view.set(prices);
  if (columns === 2) view.set(rates, n);
  const status = api.evaluate(n, columns, columns === 1 ? rates : 0);
  if (status < 0) {
    if (status === -1) return budget;
    return { code: status % 2 ? 'expression-number' : 'expression-value', row: Math.floor((-status-2)/2) };
  }
  const result = new Array(n);
  for (let i = 0; i < n; i++) result[i] = view[i];
  return result;
}
const versions = { interpreter, numeric, rust };
let checks = 0;
function check(...args) {
  const expected = interpreter(...args);
  for (const fn of [numeric, rust]) {
    assert.deepStrictEqual(fn(...args), expected);
    checks++;
  }
}
const rows = [];
const smoke = process.argv.includes('--verify');
const sizes = { array: [1, 8, 32, 128, 512, 1000, 2048, 4096, 8192, 10_000], table: [1, 8, 32, 128, 512, 1000] };
let sink = 0;
const start = new Date().toISOString();
for (const [format, counts] of Object.entries(sizes)) {
  const columns = format === 'array' ? 1 : 2;
  assert.equal(api.prepare(max(columns)+1, columns), 0);
  for (const broken of [[-0, 0, 200], [200, NaN, Infinity], [Number.MAX_VALUE, NaN], [NaN, Number.MAX_VALUE],
    [], new Array(max(columns)+1).fill(1)]) {
    check(broken, columns === 1 ? -100 : broken.map(() => -100), columns);
  }
  for (const n of counts) {
    const prices = Array.from({ length: n }, (_, i) => i ? (i % 200) * 1.07 : 200);
    const rates = columns === 1 ? 15 : prices.map((_, i) => i ? i % 101 : 15);
    check(prices, rates, columns);
    assert.equal(rust(prices, rates, columns)[0], 170);
    assert.equal(rust(prices, columns === 1 ? 20 : prices.map(() => 20), columns)[0], 160);
    if (smoke) continue;
    const repeats = Math.max(1, Math.ceil(2048 / n));
    for (let block = -1; block < 3; block++) {
      for (let i = 0; i < (block < 0 ? 6 : 21); i++) {
        const sequence = Object.keys(versions);
        const order = (i+block+3) % 3;
        for (const name of [...sequence.slice(order), ...sequence.slice(0, order)]) {
          const fn = versions[name];
          let answer;
          const t = performance.now();
          for (let rep = 0; rep < repeats; rep++) answer = fn(prices, rates, columns);
          const ms = (performance.now() - t) / repeats;
          sink += answer.at(-1);
          if (block >= 0) rows.push({ format, n, name, block, i, ms, repeats,
            inputBytes: columns * n * 8, outputBytes: n * 8 });
        }
      }
    }
  }
}
const summary = {};
if (!smoke) {
  const p95 = samples => samples.map(row => row.ms).sort((a,b) => a-b)[Math.ceil(samples.length * .95)-1];
  for (const [format, counts] of Object.entries(sizes)) {
    const stats = counts.map(n => {
      const samples = rows.filter(row => row.n === n && row.format === format);
      const metrics = group => Object.fromEntries(Object.keys(versions).map(name =>
        [name, p95(group.filter(r => r.name === name))]));
      const rounds = [0,1,2].map(block => metrics(samples.filter(row => row.block === block)));
      return { n, rounds, pooled: metrics(samples),
        passes: rounds.every(row => row.rust <= .7 * row.numeric) };
    });
    // Last point alone never establishes a crossover.
    summary[format] = { stats, threshold: stats.find((row, i) =>
      stats.length - i >= 3 && stats.slice(i).every(entry => entry.passes))?.n ?? null };
  }
  assert.ok(Number.isFinite(sink));
  writeFileSync(output + 'batch.json', JSON.stringify({
    start, end: new Date().toISOString(), node: process.version, checks, rows, summary,
    wasm: binary.byteLength, gzip: gzipSync(binary).byteLength, linearBytes: api.memory.buffer.byteLength,
  }) + '\n');
}
console.log(JSON.stringify({ checks, thresholds: Object.entries(summary).map(([name,r]) => [name,r.threshold]) }));

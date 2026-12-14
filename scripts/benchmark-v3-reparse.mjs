// node scripts/benchmark-v3-reparse.mjs 8165b18
// Measure the UTF-16 Wasm ABI in isolation. Browser presentation has its own benchmark.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const baseline = process.argv[2];
assert.match(baseline ?? '', /^[0-9a-f]{7,40}$/, 'Supply a baseline commit hash');
const file = 'compiler-v3/prebuilt.wasm';
const engines = [
  execFileSync('git', ['show', baseline + ':' + file], { windowsHide: true }),
  readFileSync(file),
].map(bytes => new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports);
assert.equal(engines[0].abi_version(), engines[1].abi_version());

const source = 'Title\n\n' + Array.from({ length: 900 }, (_, i) =>
  '## Group ' + i + '\n\nPlain text paragraph with a number ' + i + ' and a formula {{ a * 2 }}.\n\n').join('');
const count = 400;
for (const engine of engines) {
  const ptr = engine.prepare_source(source.length);
  new Uint16Array(engine.memory.buffer, ptr, source.length).set(Buffer.from(source, 'ascii'));
  assert.ok(engine.parse_document() > 0);
}

function edit(engine, at, insert, undo) {
  const length = insert && undo ? 0 : 1;
  const ptr = engine.prepare_edit(length);
  if (length) new Uint16Array(engine.memory.buffer, ptr, 1)[0] = undo ? source.charCodeAt(at) : 120;
  const records = engine.parse_edit(at, insert && !undo ? at : at + 1);
  if (records <= 0) throw Error('Unexpected parser fallback');
  return records;
}

for (const group of [0, 450, 899]) {
  const at = source.indexOf('paragraph', source.indexOf('## Group ' + group + '\n')) + 2;
  for (const insert of [false, true]) {
    for (const undo of [false, true]) {
      const snapshots = engines.map(engine => {
        const records = edit(engine, at, insert, undo);
        return Buffer.from(engine.memory.buffer, engine.records(), records * engine.record_size());
      });
      assert.deepEqual(snapshots[0], snapshots[1]);
    }
    const samples = [[], []];
    for (let round = 0; round < 14; round++) {
      for (const index of [round % 2, 1 - round % 2]) {
        const engine = engines[index];
        const start = performance.now();
        for (let i = 0; i < count; i++) edit(engine, at, insert, i % 2 === 1);
        const micros = (performance.now() - start) * 1000 / count;
        if (round >= 2) samples[index].push(micros);
      }
    }
    const medianUs = samples.map(values => values.sort((a, b) => a - b)[5]);
    console.log({ codeUnits: source.length, group, insert, medianUs });
  }
}

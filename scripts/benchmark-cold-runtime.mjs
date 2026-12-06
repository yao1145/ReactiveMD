import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { fixture } from './benchmark-compiler-stress.mjs';

const script = fileURLToPath(import.meta.url);
const cases = [
  ['plain', 10_000],
  ['article', 100],
  ['article', 600],
  ['controls', 1_000],
  ['controls', 5_000],
  ['table', 1_000],
];
const writeCount = 100;

async function measure(entry, kind, size) {
  const source = fixture(kind, size);
  const started = performance.now();
  const { compileLocal, createLocalRuntime } = await import(entry);
  const imported = performance.now();
  const result = compileLocal(source);
  const compiled = performance.now();
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  const runtimeStarted = performance.now();
  const runtime = createLocalRuntime(result.document);
  const timing = {
    importMs: imported - started,
    firstCompileMs: compiled - imported,
    createRuntimeMs: performance.now() - runtimeStarted,
  };
  try {
    if (kind === 'controls') {
      runtime.subscribe(() => {});
      const node = result.document.nodes[0];
      const write = (index) => {
        if (runtime.set(node, 3 + (index % 2)).length) throw new Error('Control rejected a benchmark write');
      };
      for (let index = 0; index < 20; index++) write(index);
      const writeStarted = performance.now();
      for (let index = 0; index < writeCount; index++) write(index);
      const written = performance.now();
      assert.equal(runtime.get(node), 4);
      for (let index = 0; index < 20; index++) {
        write(index);
        runtime.snapshot();
      }
      const readStarted = performance.now();
      for (let index = 0; index < writeCount; index++) {
        write(index);
        if (runtime.snapshot().state.v0 !== 3 + (index % 2)) throw new Error('Unexpected snapshot value');
      }
      timing.writeMs = (written - writeStarted) / writeCount;
      timing.writeAndSnapshotMs = (performance.now() - readStarted) / writeCount;
    }
    return timing;
  } finally {
    runtime.dispose();
  }
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    medianMs: sorted[Math.ceil(sorted.length / 2) - 1],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    samples,
  };
}

function compare() {
  const { values } = parseArgs({ options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: 'dist-library/reactive-md.js' },
    samples: { type: 'string', default: '15' },
    output: { type: 'string' },
  } });
  assert.ok(values.baseline, 'Pass --baseline with the path to a saved reactive-md.js build');
  const sampleCount = Number(values.samples);
  assert.ok(Number.isSafeInteger(sampleCount) && sampleCount > 0, '--samples must be a positive integer');
  const entries = {
    before: pathToFileURL(resolve(values.baseline)).href,
    after: pathToFileURL(resolve(values.candidate)).href,
  };
  const results = cases.map(([kind, size]) => {
    const samples = { before: [], after: [] };
    for (let index = 0; index < sampleCount; index++) {
      const order = index % 2 ? ['after', 'before'] : ['before', 'after'];
      for (const variant of order) {
        const raw = execFileSync(process.execPath, [script, '--measure-cold', entries[variant], kind, String(size)], {
          encoding: 'utf8',
          timeout: 30_000,
        });
        samples[variant].push(JSON.parse(raw));
      }
    }
    const phases = Object.fromEntries(Object.keys(samples.before[0]).map((phase) => [
      phase,
      Object.fromEntries(Object.entries(samples).map(([variant, runs]) => [
        variant, summarize(runs.map((result) => result[phase])),
      ])),
    ]));
    return { id: `${kind}-${size}`, phases };
  });
  const report = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model,
    sampleCount,
    writeCount,
    entries,
    results,
  };
  const json = JSON.stringify(report, null, 2) + '\n';
  if (values.output) writeFileSync(values.output, json);
  else process.stdout.write(json);
}

if (process.argv[2] === '--measure-cold') {
  const [, , , entry, kind, size] = process.argv;
  console.log(JSON.stringify(await measure(entry, kind, Number(size))));
} else {
  compare();
}

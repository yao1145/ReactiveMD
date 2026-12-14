// Predeclared R1 = expression lexer + call slots. R2 = inline + tag scan.
// Count whole stages including rejection and JS replay. Compare full open/edit
// separately with the stage clock switched off. Controls share the same hooks.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { benchmarks } from './corpus.mjs';
import { createLocalCompileSession, lab } from '../../artifacts/p4-rust/experiment-host.mjs';
import { createCandidate } from './candidate.mjs';

const out = 'artifacts/p4-rust/';
const binary = readFileSync(out + 'experiments.wasm');
const module = new WebAssembly.Module(binary);
const smoke = process.argv.includes('--verify');
const rounds = smoke ? 3 : Number(process.argv[2] ?? 21);
assert.ok(Number.isInteger(rounds) && rounds >= 3);
const rows = [];
const started = new Date().toISOString();
for (const [lane, { options, source, marker, replace }] of Object.entries(benchmarks)) {
  const digest = createHash('sha256').update(source, 'utf16le').digest('hex');
  for (const collect of [true, false]) {
    for (let block = smoke ? 0 : -1; block < (smoke ? 1 : 3); block++) {
      for (let i = 0; i < (block === -1 ? 7 : rounds); i++) {
        const next = source.replace(marker, replace(i));
        assert.notEqual(next, source);
        for (const rust of (i + block) % 2 === 0 ? [true, false] : [false, true]) {
          const startedAt = performance.now();
          const candidate = rust ? createCandidate(module) : undefined;
          lab.reset(lane, candidate, collect);
          const session = createLocalCompileSession();
          try {
            const begin = performance.now();
            const first = session.compileShared(source, options);
            const open = performance.now();
            const stageOpen = lab.duration, openHits = lab.hits, openCalls = lab.calls;
            const second = session.compileShared(next, options);
            const finish = performance.now();
            assert.ok(first.ok && second.ok, 'invalid benchmark input: ' + JSON.stringify(first.diagnostics.slice(0, 2)));
            assert.equal(session.stats.backend, 'v3');
            if (block >= 0) rows.push({
              lane, collect, block, i, rust, digest, length: source.length,
              initialize: begin-startedAt, open: open-startedAt, edit: finish-open, total: finish-startedAt,
              stageOpen, stageEdit: lab.duration-stageOpen, openHits, editHits: lab.hits-openHits,
              openCalls, editCalls: lab.calls-openCalls, route: session.stats.route,
              ...candidate?.stats(),
            });
          } finally { session.dispose(); }
        }
      }
    }
  }
}
if (smoke) {
  for (const lane of ['r1','r2']) {
    const sample = rows.find(row => row.lane === lane && row.rust && row.collect);
    assert.ok(sample.openHits > 0, lane + ' did not run');
    console.log(lane, sample.length, 'open/edit hits', sample.openHits, sample.editHits, sample.route);
  }
  process.exit(0);
}
const summary = {};
function p95(samples) {
  return samples.toSorted((a,b) => a-b)[Math.ceil(samples.length * 0.95) - 1];
}
for (const lane of ['r1','r2']) {
  summary[lane] = {};
  for (const metric of ['stageOpen', 'stageEdit', 'open', 'edit', 'total']) {
    const sample = rows.filter(r => r.lane === lane && r.collect === metric.startsWith('stage'));
    const summarize = rows => [false, true].map(rust => +p95(rows.filter(r => r.rust === rust).map(r => r[metric])).toFixed(5));
    summary[lane][metric] = {
      rounds: [0,1,2].map(i => summarize(sample.filter(r => r.block === i))),
      pooled: summarize(sample),
    };
  }
}
const result = { started, finished: new Date().toISOString(), node: process.version,
  rounds, wasm: binary.byteLength, gzip: gzipSync(binary).byteLength, summary, rows };
writeFileSync(out + 'comparison.json', JSON.stringify(result) + '\n');
console.log(JSON.stringify(summary));

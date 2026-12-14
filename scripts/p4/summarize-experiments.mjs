import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

// Specify multiple fresh-process output directories to pool individual
// observations. Never average percentile estimates. Keep invalid runs visible.
const out = 'artifacts/p4-rust';
const directories = process.argv.slice(2);
if (!directories.length) directories.push(out);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const files = {};
function read(name, dir = out) {
  const file = join(dir, name + '.json');
  const data = readFileSync(file);
  files[file.replaceAll('\\', '/')] = hash(data);
  return JSON.parse(data);
}
const r0 = read('r0'), records = read('records'), { reports, comparisons } = read('sessions');
const compare = directories.map(dir => read('comparison', dir));
const shift = directories.map(dir => read('shift', dir));
const batch = directories.map(dir => read('batch', dir));
const retention = read('shift-retention');
for (const [i, sample] of compare.entries()) {
  assert.equal(sample.node, compare[0].node);
  assert.equal(sample.rounds, compare[0].rounds);
  assert.equal(batch[i].node, sample.node);
  assert.equal(batch[i].checks, batch[0].checks);
}
for (const list of [compare, shift, batch]) {
  assert.equal(new Set(list.map(item => item.started ?? item.start)).size, list.length, 'duplicate trial');
}
const q = (values, p = .95) => {
  assert.ok(values.length && values.every(Number.isFinite), 'Missing or invalid sample');
  return +values.toSorted((a,b) => a-b)[Math.ceil(p * values.length)-1].toFixed(6);
};
const sizes = Object.fromEntries(['experiments.wasm','shift.wasm','batch.wasm'].map(name => {
  const bytes = readFileSync(join(out, name));
  return [name, { bytes: bytes.byteLength, gzip: gzipSync(bytes).byteLength, sha256:hash(bytes) }];
}));
const adapter = readFileSync('scripts/p4/candidate.mjs','utf8').replaceAll('\r\n','\n');
sizes.adapterSource = { bytes: Buffer.byteLength(adapter), gzip:gzipSync(adapter).byteLength };
const long = r0.modes.steady.scenes.complex;
const frame = long.slowFrame;
const trace = frame.workerTrace;
const stage = {
  workerMs: trace.sentAt - trace.receivedAt,
  compileMs: trace.stages.compile.inclusiveMs, analysisMs: trace.metrics.analysisMs,
  scanned: trace.scannedCodeUnits, reusedBlocks: trace.reusedBlocks, transferUnits: trace.transferredCodeUnits,
  wasmBytes: trace.linearMemoryBytes, route: trace.route, backend: trace.backend,
  sceneHeaps: [long.before, long.after].map(sample => ({
    page: sample.pageHeap.usedSize, workers: sample.workers.map(w => w.heap.usedSize),
  })),
};
const scenes = {};
for (const [mode, report] of Object.entries(r0.modes)) {
  scenes[mode] = {};
  for (const [scene, value] of Object.entries(report.scenes)) {
    scenes[mode][scene] = {
      baseline: value.baseline, keys: value.coverage.keys, traced: value.traced,
      presented: value.coverage.presented, merged: value.coverage.merged, missing: value.coverage.missing,
      routes: value.coverage.routes, p95: Object.fromEntries(
        Object.entries(value.stages).map(([key, group]) => [key, group.p95 ?? null])),
    };
  }
}
const summary = {
  summariesOf: directories.length, node: compare[0].node, samplesPerArm: 3*compare[0].rounds*directories.length,
  machine: r0.modes.steady.machine, browser: r0.modes.steady.browser, sizes,
  diagnostics: {
    official: r0.official, inputHashes: r0.files,
    diagnostic: r0.modes.steady.packages['reactive-md'].sha256,
    scenes, workerCounts: r0.workerCounts, slowFrameCosts: stage,
    slowFrame: Object.fromEntries(['documentId','purpose','revision','traceId','presented','toWorker',
      'toWorkerThread','fromWorkerThread','fromWorker','fromKey','domToPaint','paintToPresent',
      'analysisJsonBytes','patchJsonBytes'].map(k => [k, frame[k]])),
    references: r0.references,
  },
  parity: {
    comparisons, policyRefusals: reports.filter(r=>r.policyRefusal).reduce((n,r) => n + 2*r.revisions.length,0),
    candidateHits: Object.fromEntries(['r1','r2'].map(lane => [lane,
      reports.filter(r => r.lane === lane && r.variant === 'rust').reduce((sum, r) => sum + r.hits, 0)])),
    expressions: records.expressions, tags: records.tags, inline: records.inline, reasons: records.resources.counts,
    batchChecks: batch[0].checks,
  },
  experiments: {}, files,
};
for (const lane of ['r1','r2']) {
  const rows = compare.flatMap(r => r.rows).filter(r => r.lane === lane);
  const diagnostic = rows.filter(r => r.collect && r.rust);
  for (const collect of [true, false]) for (const rust of [true, false]) {
    assert.equal(rows.filter(r => r.collect === collect && r.rust === rust).length, summary.samplesPerArm);
  }
  assert.equal(new Set(rows.map(r => r.digest)).size, 1);
  const timings = {};
  for (const key of ['stageOpen','stageEdit','initialize','open','edit','total']) {
    const pool = list => [false,true].map(rust =>
      q(list.filter(r => r.rust === rust && r.collect === key.startsWith('stage')).map(r => r[key])));
    timings[key] = { pooled: pool(rows), processes: compare.map(d => pool(d.rows.filter(r=>r.lane===lane))) };
  }
  summary.experiments[lane] = {
    digest: rows[0].digest, units: rows[0].length, timings,
    openHits: diagnostic.reduce((n,r)=>n+r.openHits,0), editHits: diagnostic.reduce((n,r)=>n+r.editHits,0),
    resources: Math.max(...diagnostic.map(r=>r.linearBytes)),
    fallbacks: diagnostic.reduce((n,r)=>n+Object.values(r.counts)
      .reduce((m,stat) => m+Object.values(stat.reasons).reduce((s,v)=>s+v,0),0),0),
  };
}
if (existsSync(join(out,'demo-source.json'))) {
  const demo = read('demo-source');
  assert.equal(demo.digest, r0.modes.steady.scenes.complex.source);
  summary.experiments.demoSource = { digest:demo.digest, ...demo.summary };
}
const translations = summary.experiments.r4 = {};
for (const name of ['shift','long']) {
  const items = shift.map(doc => doc.results[name]);
  assert.equal(new Set(items.map(item => item.digest)).size, 1);
  const { length, ranges, uploadBytes, linearBytes, digest } = items[0];
  const checkpoint = retention.results[name].checkpoints;
  const modes = {};
  for (const key of ['current','deferred','packed']) {
    const samples = items.flatMap(item => item.samples).filter(row=>row.key===key);
    assert.equal(samples.length, summary.samplesPerArm);
    const afterGC = checkpoint[key];
    assert.equal(afterGC[4].i, 5000);
    assert.equal(afterGC[9].i, 10000);
    modes[key] = {
      translate:q(samples.map(r=>r.translate)), total:q(samples.map(r=>r.total)),
      heapDelta:afterGC[9].heap-afterGC[4].heap, maxSampledHeap:Math.max(...afterGC.map(r=>r.heap)),
    };
  }
  translations[name] = { length, ranges, uploadBytes, linearBytes, digest, modes };
}
const batches = summary.experiments.r5 = { linearBytes: Math.max(...batch.map(doc => doc.linearBytes)) };
for (const format of ['array','table']) {
  const rows = batch.flatMap(doc => doc.rows).filter(row=>row.format===format);
  const sizes = [...new Set(rows.map(row=>row.n))].sort((a,b)=>a-b);
  batches[format] = {
    thresholds: batch.map(doc=>doc.summary[format].threshold),
    p95: sizes.map(n=>[n,...['interpreter','numeric','rust'].map(name=>{
      const arm = rows.filter(row=>row.n===n && row.name===name);
      assert.equal(arm.length, summary.samplesPerArm);
      return q(arm.map(row=>row.ms));
    })]),
  };
}
writeFileSync(join(out, 'evidence.json'), JSON.stringify(summary, null, 2) + '\n');
console.log('Report SHA-256:',hash(readFileSync(join(out, 'evidence.json'))));

// Join without subtracting unrelated percentiles. Missing/coalesced frames
// stay in the coverage totals, not in the presentation distribution.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const [demo, out = 'artifacts/p4-rust'] = process.argv.slice(2);
if (!demo) throw Error('Pass the directory containing the four Demo P4 reports.');
const files = {};
const read = (dir, name) => {
  const source = readFileSync(join(dir, name));
  files[name] = createHash('sha256').update(source).digest('hex');
  return JSON.parse(source);
};
const compact = (rows, fn) => {
  const list = rows.map(fn).filter(Number.isFinite).sort((a,b) => a-b);
  const q = p => Number(list[Math.ceil(p*list.length)-1]?.toFixed(4));
  return list.length ? { n: list.length, p50: q(.5), p95: q(.95) } : { n: 0 };
};
const node = read(out, 'diagnostic.json');
const clean = read(out, 'production.json');
const references = read(out, 'references.json');
assert.equal(node.rows.length, clean.rows.length);
for (const [i, row] of node.rows.entries()) {
  for (const key of ['id','sourceSha256','lane','documentId','revision','route','backend','ok']) {
    assert.equal(row[key], clean.rows[i][key], key + ' at row ' + i);
  }
}
const lock = existsSync(join(demo, 'official-package-lock.json'))
  ? read(demo, 'official-package-lock.json') : undefined;
const official = lock && {
  demo: lock.demo, packages: Object.fromEntries(Object.entries(lock.files).map(([name, value]) => {
    assert.equal(value.integrity, value.registry, name);
    assert.equal(value.version, value.installed, name);
    return [name, { version: value.version, sha256: value.sha256 }];
  })),
};
const modes = {};
for (const mode of ['steady','continuous']) {
  const control = read(demo, 'p4-baseline-' + mode + '.json');
  const probe = read(demo, 'p4-probe-' + mode + '.json');
  assert.equal(control.browser, probe.browser);
  assert.deepEqual(control.viewport, probe.viewport);
  assert.deepEqual(Object.keys(control.results).sort(), Object.keys(probe.results).sort());
  if (official) {
    for (const [name, value] of Object.entries(official.packages)) {
      const measured = probe.build.packages[name];
      assert.equal(measured.version, value.version);
      if (name === 'reactive-md-editor') assert.equal(measured.sha256, value.sha256);
    }
  }
  const scenes = {};
  for (const [key, scene] of Object.entries(probe.results)) {
    const baseline = control.results[key];
    assert.equal(scene.characters, baseline.characters);
    if (baseline.source) assert.equal(scene.source, baseline.source);
    assert.equal(scene.coverage.keys, baseline.coverage.keys);
    assert.equal(scene.rows.length, scene.coverage.keys);
    const traced = scene.rows.filter(row => row.workerTrace);
    assert.equal(traced.length, scene.coverage.dispatched);
    for (const row of traced) {
      const t = row.workerTrace;
      assert.equal(row.route, t.route);
      for (const k of ['traceId','documentId','revision','sourceRevision']) assert.equal(t[k],row[k]);
      assert.equal(t.id, row.requestId);
      assert.equal(row.purpose, 'preview');
      assert.ok(Math.abs(row.rtt - ((t.receivedAt-row.sentEpoch) + (t.sentAt-t.receivedAt) + (row.receivedEpoch-t.sentAt))) < .1);
    }
    const metrics = {
      input: row => row.toWorker, inbound: row => row.workerTrace.receivedAt-row.sentEpoch,
      worker: row => row.workerTrace.sentAt - row.workerTrace.receivedAt,
      outbound: row => row.receivedEpoch-row.workerTrace.sentAt, afterReceive: row => row.fromWorker,
      domToPaint: row => row.domToPaint, paintToFrame: row => row.paintToPresent,
      frame: row => row.presented, compile: row => row.workerTrace.stages.compile?.inclusiveMs,
      transferUnits: row => row.workerTrace.transferredCodeUnits,
      copy: row => row.workerTrace.sourceSpliceMs,
      factSync: row => row.workerTrace.stages.factSync?.selfMs,
      invalidation: row => row.workerTrace.stages.invalidate?.selfMs,
      shift: row => row.workerTrace.stages.shiftMarkdown?.selfMs,
      tasks: row => row.workerTrace.semanticTasks?.evaluated, reused: row => row.workerTrace.semanticTasks?.reused,
      analysisBytes: row => row.analysisJsonBytes, patchBytes: row => row.patchJsonBytes,
    };
    scenes[key] = {
      coverage: scene.coverage, traced: traced.length, source: scene.source,
      baseline: baseline.metrics.presented, before: scene.before, after: scene.after,
      stages: Object.fromEntries(Object.entries(metrics).map(([name,fn]) => [name,compact(traced,fn)])),
      ...(key === 'complex' && { slowFrame: traced.filter(row => row.status === 'presented')
        .sort((a,b) => b.presented-a.presented)[0] }),
    };
  }
  modes[mode] = { browser: probe.browser, machine: probe.machine, packages: probe.build.packages, scenes };
}
const invalid = node.rows.find(row => row.documentId === 'references/true' && row.kind === 'invalid');
writeFileSync(join(out, 'r0.json'), JSON.stringify({
  files, official, modes, workerCounts: node.counts, invalid,
  references: { v2: references.v2, v3: references.v3, invalid: references.work.find(row => row.kind === 'invalid') },
}, null, 2) + '\n');
console.log('Correlated real Worker revisions in both browser modes and ' + node.rows.length + ' Node requests.');

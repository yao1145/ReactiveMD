import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { identify } from './compiler-soak-package.mjs';

// Summarize the unchanged seven-group gate. Heap samples describe a particular
// post-GC window, not UI latencies or a proof that arbitrary uses cannot leak.
const [directory, pluginReport, archive] = process.argv.slice(2);
assert.ok(directory, 'node scripts/summarize-p4-soak.mjs SOAK_DIR [SELECTOR_REPORT ENGINE.tgz]');
assert.ok(process.env.RMD_V3_CONSUMER, 'RMD_V3_CONSUMER must point at the frozen installed project');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const file = name => join(directory, name + '.json');
const summary = read(file('summary'));
const target = identify();
const result = {
  ...target, started: summary.started, finished: summary.finished,
  sampling: 'Node: two GC turns per checkpoint; Chromium: CDP collection per isolate. OLS slopes over 5000–10000 inclusive. Independent runs; host includes the reference where applicable.',
  tasks: {},
};
const tasks = ['lifecycle', 'churn', 'distinct', 'repeat', 'browser', 'shift', 'long'];
assert.equal(summary.status, 'passed');
assert.deepEqual(Object.keys(summary.tests).sort(), [...tasks].sort());

function trend(samples, value = point => point.heapUsed) {
  const rows = samples.filter(point => point.edit >= 5000 && point.edit <= 10000);
  assert.equal(rows[0]?.edit, 5000);
  assert.equal(rows.at(-1)?.edit, 10000);
  const sizes = rows.map(value);
  assert.ok(sizes.length >= 3 && sizes.every(Number.isFinite));
  assert.ok(rows.slice(1).every(({ edit }, i) => rows[i].edit < edit), 'checkpoints out of order');
  const mean = rows.reduce((sum, item) => sum + item.edit, 0) / rows.length;
  const covariance = rows.reduce((sum, item, i) => sum + (item.edit - mean) * sizes[i], 0);
  const variance = rows.reduce((sum, item) => sum + (item.edit - mean) ** 2, 0);
  const increases = sizes.slice(1).filter((size, i) => size > sizes[i]).length;
  return { fromEdit: 5000, toEdit: 10000, samples: rows.length, startBytes: sizes[0], endBytes: sizes.at(-1),
    deltaBytes: sizes.at(-1) - sizes[0], minBytes: Math.min(...sizes), maxBytes: Math.max(...sizes),
    rangeBytes: Math.max(...sizes) - Math.min(...sizes),
    fittedBytesPer1000Edits: Math.round(covariance * 1000 / variance), increases,
    everyStepIncreased: increases === rows.length - 1 };
}

for (const task of tasks) {
  const report = read(file(task));
  for (const [key, value] of Object.entries(target)) {
    assert.equal(report[key], value, task + ': ' + key + ' mismatch');
    assert.equal(summary[key], value, 'summary: ' + key + ' mismatch');
  }
  assert.equal(report.status, 'passed');
  assert.equal(summary.tests[task].finished, report.finished);
  if (task === 'lifecycle') {
    const { retiredControls, lateWrite, diagnostics, observedLiveResults } = report;
    assert.equal(lateWrite, false);
    assert.ok(diagnostics.every(sample => sample.retained === 100));
    result.tasks[task] = {
      status: 'passed', method: 'retirement / delayed writes / 10,000 saves with intermittent storage failures',
      retiredControls, lateWrite, observedLiveResults,
      retainedWarnings: diagnostics.at(-1).retained,
      host: trend(diagnostics.map(({ save, heapUsed }) => ({ edit: save, heapUsed }))),
    };
    continue;
  }
  const { checkpoints } = report;
  const count = report.counts ?? report;
  assert.equal(count.edits, 10000, task + ' must include 10,000 edits');
  assert.equal(count.comparisons, task === 'churn' ? 10003 : 10001, task + ' missing comparisons');
  const out = result.tasks[task] = {
    method: task === 'long' ? 'finite snapshots' : 'fresh JS per revision',
    edits: count.edits, comparisons: count.comparisons, expectedErrors: count.invalid ?? 0,
    cacheLimits: report.capacity, peakEntries: report.maxima, routes: report.routes,
    patches: count.patchResponses ?? count.patches, translatedSubtrees: count.translatedSubtrees,
    stateChecks: count.stateChecks,
    cache: checkpoints.filter(row => row.edit === 5000 || row.edit === 10000)
      .map(row => ({ edit: row.edit, parse: row.entries?.parse ?? row.parse, semantic: row.entries?.semantic ?? row.semantic })),
  };
  if (task === 'browser') {
    out.browser = report.browser;
    out.page = trend(checkpoints, row => row.host.usedSize);
    out.worker = trend(checkpoints, row => row.worker.usedSize);
    out.resources = report.disposal.lifecycle;
    out.dom = [checkpoints.find(row => row.edit === 5000).dom, checkpoints.at(-1).dom];
    assert.equal(out.resources.timers, 0);
    assert.equal(out.resources.subscriptions, 0);
  } else if (checkpoints[0].memory) {
    assert.equal(count.mismatches, 0);
    out.worker = trend(checkpoints, row => row.memory.heapUsed);
    out.host = trend(checkpoints, row => row.host.heapUsed);
    out.wasmInstances = Math.max(...checkpoints.map(row => row.instances));
    out.wasmBytesAfterDispose = report.disposed.wasmBytes;
    out.oldReferences = checkpoints.at(-1).liveOld;
    out.disposed = report.disposed.disposed;
    assert.equal(out.wasmInstances, 1);
    assert.equal(out.disposed, true);
  } else {
    out.host = trend(checkpoints);
    out.afterDisposeBytes = report.disposedHeapUsed;
  }
}

if (pluginReport || archive) {
  assert.ok(pluginReport && archive, 'Both the plugin report and the packed engine are required');
  const plugins = read(pluginReport);
  assert.equal(plugins.status, 'passed');
  const bytes = readFileSync(archive);
  assert.equal(plugins.engineSha256, createHash('sha256').update(bytes).digest('hex'));
  const lock = read(resolve(process.env.RMD_V3_CONSUMER, 'package-lock.json'));
  assert.equal(lock.packages['node_modules/reactive-md'].integrity,
    'sha512-' + createHash('sha512').update(bytes).digest('base64'));
  for (const [name, installed] of Object.entries(plugins.installed)) {
    const dependency = lock.packages['node_modules/' + name];
    if (!dependency && name !== 'reactive-md') continue;
    assert.equal(dependency.version, installed.version);
    assert.equal(dependency.integrity, installed.integrity);
  }
  result.installed = plugins.installed;
  result.engineSha256 = plugins.engineSha256;
  result.selectorSha256 = plugins.selectorSha256;
  assert.equal(plugins.longRename.status, 'passed');
  assert.equal(plugins.longRename.edits, 10000);
  assert.equal(plugins.longRename.comparisons, 10001);
  assert.equal(plugins.longRename.invalid, 1667);
  for (const test of plugins.browsers) {
    assert.equal(test.status, 'passed');
    assert.equal(test.resources.timers, 0);
    assert.equal(test.resources.subscriptions, 0);
    assert.equal(test.resources.mounts, test.resources.cleanups);
  }
  const production = plugins.browsers.find(item => item.engine === 'chromium' && !item.strictMode);
  assert.equal(production.schemaChecks.at(-1).steps, 10000);
  assert.equal(production.schemaChecks.at(-1).migrations, 5000);
  result.tasks.selectorSchema = {
    method: '10,000 schema transitions in one live Chromium React root; not source edits',
    resources: production.resources, browser: production.version,
    page: trend(production.schemaChecks), ...production.schemaChecks.at(-1),
  };
  const { checkpoints, ...info } = plugins.longRename;
  result.tasks.longRename = {
    ...info, host: trend(checkpoints),
    cache: checkpoints.filter(row => row.edit === 5000 || row.edit === 10000)
      .map(({ edit, parse, semantic }) => ({ edit, parse, semantic })),
  };
}

writeFileSync(file('p4-evidence'), JSON.stringify(result, null, 2) + '\n');
console.log('Verified', Object.keys(result.tasks).length, 'groups; wrote', file('p4-evidence'));

// node --expose-gc scripts/verify-compiler-macro-worker.mjs [edits=10000] [report.json]
// Exercise the installed consumer with RMD_V3_CONSUMER, or use the local build.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { exported, identify } from './compiler-soak-package.mjs';

const { startLocalCompileWorker, LocalCompileScheduler } = await import(exported('reactive-md'));
const { createCompilerV2CompileSession } = await import(exported('reactive-md/compiler/v2'));
const { analyzeLocalSource } = await import(exported('reactive-md/authoring'));

async function heap() {
  await turn();
  global.gc();
  await turn();
  global.gc();
  return process.memoryUsage().heapUsed;
}

if (!isMainThread) {
  const scope = { onmessage: null, postMessage: result => parentPort.postMessage(result) };
  const worker = startLocalCompileWorker(scope, { backend: 'v3' });
  parentPort.on('message', async request => {
    if (!request.checkpoint) return scope.onmessage({ data: request });
    if (request.checkpoint === 'dispose') worker.dispose();
    parentPort.postMessage({ heap: await heap() });
  });
} else {
  await run();
}

function* revisions(edits) {
  const intro = [
    '<!-- reactive-md: local-draft-4 + macros -->',
    '<theme name="default">',
    '# 标题',
    'Before **details**',
    '<number bind="total" label="Total" initial="2">',
    '<macro name="seat-card" params="limit">',
    'Seats {{ limit }}',
    '</macro>',
    '<use macro="seat-card" limit="{{ total }}">',
    '<panel title="Notes">',
    'After',
    '</panel>',
    '[Details][ref]',
    '[ref]: https://example.org/start "Title"',
    '| Name | Count |\n| --- | ---: |\n| A | 2 |',
    'Result {{ total }}.',
  ].join('\n\n');
  for (let cycle = 0; cycle < edits / 20; cycle++) {
    const stage = Math.floor(cycle / 10);
    const documentId = stage % 2 ? 'B' : 'A';
    const gap = stage % 2 ? '\r\n' : '\n';
    let source = intro.replaceAll('\n', gap).replace('标题', '标题' + cycle);
    yield { source, documentId, kind: 'heading' };
    const steps = [
      ['emoji', '标题', '标题🚀'], ['undo', '标题🚀', '标题'],
      ['label', 'Total', 'Total count'], ['equal-size', 'count', 'Count'],
      ['prose', 'Before', 'Prose before'], ['inline', 'details', 'detailsabc'],
      ['nested', 'After', 'After' + cycle], ['nested-undo', 'After' + cycle, 'After'],
      ['reference', 'org/start', 'org/end-' + cycle], ['reference-title', '"Title"', '"标题"'],
      ['table', '| A |', '| ABC |'], ['macro', 'Seats {{', 'Seats here {{'],
      ['call', 'limit="{{ total }}"', 'limit="{{ total + 1 }}"'],
      ['invalid', 'Result {{ total }}', 'Result {{ unknown }}'],
      ['repair', 'Result {{ unknown }}', 'Result {{ total }}'],
      ['declaration', 'initial="2"', 'initial="3"'],
      ['post-repair', '标题', '修复标题'], ['restore', '修复标题', '标题'],
      ['append', 'total }}.', 'total }}. More.'],
    ];
    for (const [kind, before, after] of steps) {
      const next = source.replace(before, after);
      assert.notEqual(source, next, kind);
      source = next;
      yield { source, documentId, kind };
    }
  }
}

async function run() {
  assert.ok(global.gc, 'Run with --expose-gc');
  const edits = Number(process.argv[2] || 10_000);
  assert.ok(Number.isSafeInteger(edits) && edits > 0 && edits % 20 === 0);
  const output = resolve(process.argv[3] || 'artifacts/compiler-soak/macro.json');
  await mkdir(dirname(output), { recursive: true });
  const options = { strict: true, markdownBreaks: true };
  const report = { ...identify(), node: process.version, edits, comparisons: 0, invalid: 0,
    routes: {}, requests: 0, patches: 0, duplicateFrames: 0, checkpoints: [] };
  const worker = new Worker(new URL(import.meta.url));
  let pending, checkpoint, preview;
  const transport = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(message) {
      report.requests++;
      worker.postMessage(message);
    },
    terminate() { void worker.terminate(); },
  };
  worker.on('error', error => { throw error; });
  worker.on('message', data => {
    if (data.heap) return checkpoint(data.heap);
    if (data.patch) report.patches++;
    if (data.metrics?.route) {
      const key = data.metrics.route;
      report.routes[key] = (report.routes[key] || 0) + 1;
    }
    transport.onmessage({ data });
    // Repeat a real second frame. A duplicate must not publish an extra
    // result or advance the scheduler's base revision.
    if (data.kind === 'author-analysis' && report.requests % 37 === 0) {
      report.duplicateFrames++;
      transport.onmessage({ data: structuredClone(data) });
    }
  });
  const scheduler = new LocalCompileScheduler({
    backend: 'v3', createWorker: () => transport, shareResults: true, includeAuthorAnalysis: true,
    observer: { onTrace() {} },
    onPreview(outcome) { assert.ok(!preview); preview = outcome; },
    onResult(outcome) {
      const done = pending;
      pending = undefined;
      assert.ok(done, 'unexpected duplicate result');
      done(outcome);
    },
  });
  const sample = async position => {
    const workerBytes = await new Promise(resolve => {
      checkpoint = resolve;
      worker.postMessage({ checkpoint: position });
    });
    report.checkpoints.push({ position, workerBytes, hostBytes: await heap() });
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  };
  try {
    for (const { source, documentId, kind } of revisions(edits)) {
      preview = undefined;
      const frame = await new Promise(resolve => {
        pending = resolve;
        scheduler.schedule(source, options, undefined, 'final', { documentId, immediate: true });
      });
      assert.equal(frame.mode, 'worker');
      assert.equal(frame.documentId, documentId);
      assert.equal(frame.source, source);
      const oracle = createCompilerV2CompileSession();
      try {
        const result = oracle.compile(source, options, 'final');
        assert.equal(result.ok, kind !== 'invalid', JSON.stringify(result.diagnostics));
        assert.deepStrictEqual(frame.result, result);
        if (result.ok) assert.deepStrictEqual(preview?.result, result);
        else assert.equal(preview, undefined);
        const analysis = analyzeLocalSource(source, options, { diagnostics: false });
        assert.deepStrictEqual(frame.analysis, analysis);
      } finally { oracle.dispose(); }
      if (!frame.result.ok) report.invalid++;
      report.comparisons++;
      if (report.comparisons % 1000 === 0) await sample(report.comparisons);
    }
    assert.equal(report.comparisons, edits);
    assert.equal(report.invalid, edits / 20);
    assert.ok(report.routes.presentation > 0 && report.patches > 0);
    if (edits >= 200) assert.ok(report.duplicateFrames > 0);
    await sample('dispose');
    console.log(JSON.stringify(report));
  } finally { scheduler.dispose(); }
}

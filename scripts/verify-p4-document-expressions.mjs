// node --expose-gc scripts/verify-p4-document-expressions.mjs 10000 artifacts/p4/expressions-soak.json
// RMD_V3_CONSUMER optionally selects a strict installed tarball consumer.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { exported, identify } from './compiler-soak-package.mjs';

const { LocalCompileScheduler, createLocalRuntime, startLocalCompileWorker } = await import(exported('reactive-md'));
const { createCompilerV2CompileSession } = await import(exported('reactive-md/compiler/v2'));
const { analyzeLocalSource } = await import(exported('reactive-md/authoring'));
const { negotiateLocalDocumentExpressions: negotiate } = await import(exported('reactive-md/sdk'));
assert.equal(typeof globalThis.gc, 'function', 'Use node --expose-gc');

async function sample() {
  await turn();
  globalThis.gc();
  await turn();
  globalThis.gc();
  const { heapUsed, external, arrayBuffers } = process.memoryUsage();
  return { heapUsed, external, arrayBuffers };
}

function installWorker() {
  const scope = { onmessage: null, postMessage: message => parentPort.postMessage(message) };
  const control = startLocalCompileWorker(scope, { backend: 'v3', maxDocuments: 2 });
  parentPort.on('message', async message => {
    if (message.sample) {
      if (message.dispose) control.dispose();
      parentPort.postMessage({ sample: await sample(), disposed: control.disposed });
    } else scope.onmessage({ data: message });
  });
}

function sequence(fixture, edits) {
  const offer = fixture.offer;
  const regular = { documentExpressionsV2: negotiate(offer) };
  const altered = { documentExpressionsV2: negotiate({ ...offer, functions: [{ ...offer.functions[0], body: 'price - rate' }] }) };
  const captured = { documentExpressionsV2: negotiate({ ...offer, functions: [{
    ...offer.functions[0], dependencies: [{ name: 'extra', kind: 'number' }], body: 'price * (1 - rate / 100) + extra',
  }] }) };
  const prefix = '# Estimate\r\n\r\n<number bind="extra" label="Extra" initial="1">\r\n';
  const source = prefix + fixture.source + '\r\n\r\nNotes';
  let seed = 0x504401;
  function* run() {
    yield { source, kind: 'initial', options: regular, expected: 170 };
    for (let i = 0; i < edits / 20; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const text = source + ' 🧾 ' + seed;
      const discount = text.replace('initial="15"', 'initial="20"');
      const delta = discount.replace('initial="1"', 'initial="2"');
      const edited = discount.replace('price, rate', 'price, 15');
      const trials = [
        ['prose', text, regular, 170], ['rate', discount, regular, 160],
        ['body', discount, altered, 180], ['capture', discount, captured, 161],
        ['captured-value', delta, captured, 162], ['restore', discount, regular, 160],
        i % 2 ? ['missing-slot', discount.replace('price, rate', 'price'), regular]
          : ['broken-syntax', discount.replace('price, rate)', 'price, rate'), regular],
        ['repair', discount, regular, 160], ['resumed', text, regular, 170], ['delete', discount, undefined],
        ['recover', discount, regular, 160], ['computed', edited, regular, 170],
        ['cycle', discount.replace('price, rate', 'total, rate'), regular],
        ['fix-cycle', edited, regular, 170], ['undeclared', edited.replace('bind="price"', 'bind="cost"'), regular],
        ['restore-control', edited, regular, 170], ['rename', edited.replaceAll('price', 'cost'), regular, 170],
        ['other-document', text, altered, 185, 'second'], ['return', text, regular, 170],
        ['undo', source, regular, 170],
      ];
      for (const [kind, source, options, expected, documentId] of trials) yield { kind, source, options, expected, documentId };
    }
  }
  return run();
}

async function verify() {
  const edits = Number(process.argv[2] ?? 10000);
  assert.ok(Number.isSafeInteger(edits) && edits >= 20 && edits % 20 === 0);
  const output = resolve(process.argv[3] ?? 'artifacts/p4/expressions-soak.json');
  const fixture = JSON.parse(await readFile(new URL('../tests/fixtures/p4-document-expressions.json', import.meta.url), 'utf8'));
  const counts = { edits: 0, comparisons: 0, mismatches: 0, invalid: 0, oracleValues: 0,
    fullRequests: 0, editRequests: 0, patchResponses: 0, fullResponses: 0,
    evaluated: 0, reused: 0, compiledBlocks: 0, reusedBlocks: 0 };
  const target = identify();
  const report = { ...target, started: new Date().toISOString(), targetEdits: edits, seed: '0x504401',
    method: 'Single V3 Worker thread, two named scopes; full IR, diagnostics, raw ranges and author records checked every revision against a fresh JS session. Independent totals for successful revisions. GC twice per sample on separate turns.',
    node: process.version, counts, routes: {}, modes: {}, reasons: {}, kinds: {}, transport: {}, cacheMax: { parse: 0, semantic: 0 }, checkpoints: [] };
  await mkdir(dirname(output), { recursive: true });
  const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
  const bump = (table, key) => { table[key] = (table[key] ?? 0) + 1; };
  const worker = new Worker(new URL(import.meta.url));
  let pending;
  let stats;
  let request;
  let response;
  const adapter = {
    onmessage: null, onerror: null, onmessageerror: null, terminate() {},
    postMessage(message) {
      request = 'edit' in message ? 'edit' : 'full';
      if ('edit' in message) counts.editRequests++;
      else if ('source' in message) counts.fullRequests++;
      worker.postMessage(message);
    },
  };
  const scheduler = new LocalCompileScheduler({
    createWorker: () => adapter, shareResults: true, includeAuthorAnalysis: true, observer: { onTrace() {} },
    onResult: outcome => pending.resolve(outcome),
  });
  worker.on('message', message => {
    if (message.sample) return pending.resolve(message);
    response = message.patch ? 'patch' : 'full';
    if (message.patch) counts.patchResponses++;
    else if (message.ok) counts.fullResponses++;
    stats = message.incremental;
    adapter.onmessage({ data: message });
  });
  worker.on('error', error => pending.reject(error));
  const waitFor = action => new Promise((resolve, reject) => {
    pending = { resolve, reject };
    action();
  }).finally(() => { pending = undefined; });
  const stride = Math.max(20, Math.floor(edits / 200) * 20);
  let revision = 0;
  try {
    for (const { kind, source, options, expected, documentId = 'quote' } of sequence(fixture, edits)) {
      const frame = await waitFor(() => scheduler.schedule(source, options, undefined, 'final', { documentId, immediate: true }));
      assert.equal(frame.mode, 'worker');
      assert.equal(frame.documentId, documentId);
      assert.equal(stats.backend, 'v3');
      const transport = request + '/' + response;
      bump(report.transport[kind] ??= {}, transport);
      if (kind === 'broken-syntax' || kind === 'missing-slot') assert.equal(transport, 'edit/full');
      if (kind === 'repair') assert.equal(transport, 'full/full');
      if (kind === 'resumed') assert.equal(transport, 'edit/patch');
      for (const key of ['parse', 'semantic']) {
        const size = stats[key]?.entries ?? 0;
        report.cacheMax[key] = Math.max(report.cacheMax[key], size);
        assert.ok(size <= (key === 'parse' ? 672 : 16384));
      }
      const session = createCompilerV2CompileSession();
      try {
        const cold = session.compile(source, options, 'final');
        assert.deepStrictEqual(frame.result, cold);
        const analysis = analyzeLocalSource(source, options, { ...(cold.ok ? { document: cold.document } : {}), diagnostics: false });
        assert.deepStrictEqual(frame.analysis, analysis);
        assert.equal(cold.ok, expected !== undefined, kind + ': ' + JSON.stringify(cold.diagnostics));
        if (!cold.ok) counts.invalid++;
        else {
          const runtime = createLocalRuntime(frame.result.document);
          try {
            assert.equal(runtime.evaluate('total'), expected);
            counts.oracleValues++;
          } finally { runtime.dispose(); }
        }
      } catch (error) {
        counts.mismatches++;
        report.failure = { revision, kind, diff: error.message.slice(0, 3000) };
        throw error;
      } finally { session.dispose(); }
      counts.comparisons++;
      counts.edits = revision;
      for (const key of ['evaluated', 'reused']) counts[key] += stats.semanticTasks?.[key] ?? 0;
      for (const key of ['compiledBlocks', 'reusedBlocks']) counts[key] += stats[key] ?? 0;
      bump(report.kinds, kind);
      bump(report.routes, stats.route);
      bump(report.modes, stats.mode);
      bump(report.reasons, stats.sessionReason ?? 'continued');
      if (revision > 0 && (revision % stride === 0 || revision === edits)) {
        const memory = await waitFor(() => worker.postMessage({ sample: true }));
        const host = await sample();
        report.checkpoints.push({ revision, worker: memory.sample, host, cache: {
          parse: stats.parse?.entries ?? null, semantic: stats.semantic?.entries ?? null,
        }, sessions: { ...report.reasons } });
        console.log('discount', revision, 'Worker/host heap:', memory.sample.heapUsed, host.heapUsed);
        await save();
      }
      revision++;
    }
    const disposed = await waitFor(() => worker.postMessage({ sample: true, dispose: true }));
    assert.equal(disposed.disposed, true);
    report.disposed = disposed.sample;
    assert.deepEqual(identify(), target);
    assert.equal(counts.edits, edits);
    assert.equal(counts.comparisons, edits + 1);
    assert.equal(counts.invalid, edits / 5);
    assert.ok(counts.patchResponses > 0 && counts.reused > 0 && counts.reusedBlocks > 0);
    assert.ok(report.reasons.declarations > 0);
    const steady = report.checkpoints.filter(row => row.revision >= edits / 2);
    report.postWarmup = {};
    for (const key of ['worker', 'host']) {
      const sizes = steady.map(row => row[key].heapUsed);
      const mean = steady.reduce((sum, row) => sum + row.revision, 0) / steady.length;
      const spread = steady.reduce((sum, row) => sum + (row.revision - mean) ** 2, 0);
      const trend = spread ? steady.reduce((sum, row) => sum + (row.revision - mean) * row[key].heapUsed, 0) / spread : 0;
      report.postWarmup[key] = { startEdit: steady[0].revision, startBytes: sizes[0], endBytes: sizes.at(-1),
        leastSquaresBytesPerEdit: trend,
        deltaBytes: sizes.at(-1) - sizes[0], rangeBytes: Math.max(...sizes) - Math.min(...sizes) };
    }
    report.status = 'passed';
  } finally {
    scheduler.dispose();
    await worker.terminate();
    report.status ??= 'failed';
    report.finished = new Date().toISOString();
    report.elapsedMs = Date.parse(report.finished) - Date.parse(report.started);
    await save();
  }
}

if (isMainThread) await verify();
else installWorker();

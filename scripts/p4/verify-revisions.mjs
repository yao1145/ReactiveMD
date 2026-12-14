// Public APIs + a real structured-clone boundary. Run once on the diagnostic
// build, then again with --production to prove probes disappeared.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { dirname } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { referenceFixture, referenceRevisions } from './reference-fixture.mjs';

if (isMainThread) await verify();
else {
  if (workerData.lane === 'disabled') globalThis.WebAssembly = undefined;
  const { startLocalCompileWorker } = await import('reactive-md');
  const scope = { postMessage: message => parentPort.postMessage(message) };
  startLocalCompileWorker(scope, {
    maxDocuments: 2,
    backend: workerData.lane === 'explicit-js' ? 'v2' : 'auto',
    loadPrecompiled: (_, source) => source === workerData.precompiledSource
      ? workerData.precompiled : undefined,
  });
  parentPort.on('message', message => scope.onmessage?.({ data: message }));
  parentPort.postMessage('ready');
}

function epoch() { return performance.timeOrigin + performance.now(); }
function documents() {
  const reference = referenceFixture();
  const short = '<slider bind="rate" label="Rate" initial="15">\r\n\r\n报价 🧾 {{ 200 * (1 - rate / 100) }}';
  const mixed = Array.from({ length: 64 }, (_, i) => [
    '## 第 ' + i + ' 组 📎',
    'Text \\* escaped, ' + String.fromCharCode(96) + 'a < b' + String.fromCharCode(96) +
      ' [link](https://example.org) $x+y$ and {{ rate * ' + (i + 1) + ' }}.',
  ].join('\r\n\r\n')).join('\r\n\r\n');
  const prose = '## 首段 🧾\n\n' + '编辑这里。\n\nRepeated material.\n\n'.repeat(90);
  const append = (kind, source) => ({ kind, source });
  return {
    references: referenceRevisions(reference),
    temporary: [
      append('open', short), append('error', short.replace('rate /', 'missing /')),
      append('undo', short), append('edit', short.replace('15', '20')),
      append('syntax', short.replace('100)', '100')), append('repair', short.replace('15', '10')),
    ],
    inline: [
      append('open', short + '\r\n\r\n' + mixed),
      append('semantic', short + '\r\n\r\n' + mixed.replace('rate * 1 ', 'rate + 1 ')),
      append('structure', short + '\r\n\r\n' + mixed.replace('## 第 2 组', '## 第二组\r\n\r\n段落')),
      append('undo', short + '\r\n\r\n' + mixed),
    ],
    prose: [
      append('open', prose), append('change', prose.replace('这里', '此处')),
      append('shift', prose.replace('这里', '这里 🧪')), append('undo', prose),
    ],
    index: [append('html', '<div class="example">inline **text**</div>\n\nOK')],
  };
}

async function verify() {
  const production = process.argv.includes('--production');
  const output = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] :
    'artifacts/p4-rust/' + (production ? 'production' : 'diagnostic') + '.json';
  const { analyzeLocalSource, applyLocalResultPatch, diffSourceEdit, LOCAL_RESULT_PATCH_PROTOCOL,
    serializeLocalPrecompiled } = await import('reactive-md');
  const { createLocalCompileSession } = await import('reactive-md/compiler/session');
  const sample = documents();
  const precompiledSource = 'A frozen first frame.';
  const first = createLocalCompileSession();
  const precompiled = await serializeLocalPrecompiled(first.compile(precompiledSource, { strict: true }), { strict: true });
  first.dispose();
  const rows = [];
  const contexts = new Set();
  let id = 0;
  for (const lane of ['default', 'explicit-js', 'disabled']) {
    const worker = new Worker(new URL(import.meta.url), { workerData: { lane, precompiledSource, precompiled } });
    try {
      assert.equal((await once(worker, 'message'))[0], 'ready');
      for (const strict of [true, false]) {
        const cases = lane === 'default' ? { ...sample, precompiled: [
          { kind: 'open', source: precompiledSource }, { kind: 'normal', source: precompiledSource + '!' },
        ] } : { temporary: sample.temporary };
        // The precompiled file was built for strict=true only. A mismatched
        // registry/options hash must compile from source instead.
        for (const [name, sequence] of Object.entries(cases)) {
          const documentId = name + '/' + strict;
          const options = { strict };
          let lastSource;
          let lastResult;
          let lastCounters;
          let revision = 0;
          for (const { kind, source } of sequence) {
            const cold = backend => {
              const session = createLocalCompileSession({ backend });
              try { return structuredClone(session.compileShared(source, options)); }
              finally { session.dispose(); }
            };
            const expected = cold('v2');
            assert.deepStrictEqual(cold('v3'), expected, 'cold ' + documentId + ':' + kind);
            const analysis = analyzeLocalSource(source, options, {
              ...(expected.ok ? { document: expected.document } : {}), diagnostics: false,
            });
            const edit = lastSource === undefined ? null : diffSourceEdit(lastSource, source);
            const request = {
              id: ++id, traceId: 'p4/' + id, requestId: id, documentId, sourceRevision: ++revision, revision,
              includeAuthorAnalysis: true, protocol: LOCAL_RESULT_PATCH_PROTOCOL,
              ...(edit ? { baseRevision: revision - 1, edit, targetLength: source.length } : { source, options }),
            };
            const response = once(worker, 'message', { signal: AbortSignal.timeout(30_000) });
            const hostSent = epoch();
            worker.postMessage(request);
            const [reply] = await response;
            const hostReceived = epoch();
            const key = lane + '/' + documentId + '/' + kind;
            assert.equal(reply.id, id, key);
            assert.equal(reply.documentId, documentId, key);
            assert.equal(reply.revision, revision, key);
            assert.equal(reply.ok, true, key + ': ' + reply.message);
            const actual = reply.patch ? applyLocalResultPatch(lastResult, reply.patch) : reply.result;
            assert.deepStrictEqual(actual, expected, 'worker ' + key);
            assert.deepStrictEqual(reply.analysis, structuredClone(analysis), 'author ' + key);
            const stats = reply.incremental;
            const trace = reply.__rmdP4Trace;
            assert.equal(stats.backend, lane === 'default' ? 'v3' : 'v2');
            if (lane === 'disabled') assert.equal(stats.fallbackReason, 'wasm-load');
            if (name === 'precompiled' && kind === 'open') assert.equal(stats.route === 'precompiled', strict);
            if (production) assert.equal('__rmdP4Trace' in reply, false);
            else {
              assert.ok(trace, 'Run node scripts/p4/build-diagnostics.mjs first, or pass --production');
              assert.equal(trace.id, id);
              assert.equal(trace.traceId, request.traceId);
              assert.equal(trace.revision, revision);
              assert.equal(trace.documentId, documentId);
              assert.equal(trace.route, stats.route);
              assert.ok(trace.sentAt >= trace.receivedAt && trace.heapAfter > 0);
              if (revision === 1) {
                assert.ok(!contexts.has(lane + '/' + trace.context));
                contexts.add(lane + '/' + trace.context);
              }
              if (stats.wasm) {
                assert.equal(trace.transferredCodeUnits, stats.wasm.transferredCodeUnits - (lastCounters?.transferredCodeUnits ?? 0));
                assert.equal(trace.reusedRecords, stats.wasm.reusedRecords - (lastCounters?.reusedRecords ?? 0));
                assert.ok(trace.linearMemoryBytes > 0);
              } else assert.equal(trace.linearMemoryBytes, null);
              if (stats.route === 'precompiled') assert.equal(trace.stages.compile, undefined);
              else assert.equal(trace.stages.compile.calls, 1);
            }
            rows.push({
              lane, documentId, revision, id, kind, strict, ok: expected.ok, diagnostics: expected.diagnostics.map(d => d.code),
              length: source.length, sourceSha256: createHash('sha256').update(source, 'utf16le').digest('hex'),
              route: stats.route, backend: stats.backend, hostSent, hostReceived, rtt: hostReceived - hostSent,
              ...(trace && { dispatchMs: trace.receivedAt - hostSent, receiveMs: hostReceived - trace.sentAt, trace }),
            });
            lastSource = source;
            lastResult = actual;
            lastCounters = stats.wasm;
          }
        }
      }
    } finally { await worker.terminate(); }
  }
  const counts = {};
  for (const row of rows) counts[row.route] = (counts[row.route] ?? 0) + 1;
  for (const route of ['rust-blocks', 'rust-index', 'shared-edit', 'presentation', 'cached', 'js', 'precompiled']) {
    assert.ok(counts[route], 'Missing actual hit: ' + route);
  }
  assert.ok(rows.some(row => row.kind === 'error' && !row.ok));
  assert.ok(rows.some(row => row.kind === 'repair' && row.ok));
  mkdirSync(dirname(output), { recursive: true });
  const summary = { node: process.version, production, comparisons: rows.length, counts };
  writeFileSync(output, JSON.stringify({ ...summary, rows }, null, 2) + '\n');
  console.log(JSON.stringify(summary));
}

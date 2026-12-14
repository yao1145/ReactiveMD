import assert from 'node:assert/strict';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { cpus } from 'node:os';
import { exported, identify } from './compiler-soak-package.mjs';

const { LocalCompileScheduler, createLocalRuntime, updateLocalRuntime, startLocalCompileWorker } = await import(exported('reactive-md'));
const { createCompilerV2CompileSession } = await import(exported('reactive-md/compiler/v2'));
const { analyzeLocalSource } = await import(exported('reactive-md/authoring'));
const { createLocalConfig, defineLocalComponent } = await import(exported('reactive-md/sdk'));

// node --expose-gc scripts/verify-compiler-soak.mjs [edits=10000] [output] [distinct|repeat|shift|prose]
// A single transport and document across the entire measured run. Force GC
// only between batches. The main isolate also hosts the independent oracle.
assert.equal(typeof globalThis.gc, 'function', 'Run with node --expose-gc');

async function snapshot() {
  await turn();
  globalThis.gc();
  await turn();
  globalThis.gc();
  const { heapUsed, heapTotal, external, arrayBuffers, rss } = process.memoryUsage();
  return { heapUsed, heapTotal, external, arrayBuffers, rss };
}

function workerMain() {
  const memories = new Set();
  let instances = 0;
  // Never hold a strong test reference to a released parser or memory.
  WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
    construct(target, args) {
      const instance = Reflect.construct(target, args);
      if (instance.exports.memory && typeof instance.exports.abi_version === 'function') {
        memories.add(new WeakRef(instance.exports.memory));
        instances++;
      }
      return instance;
    },
  });
  const scope = { onmessage: null, postMessage: data => parentPort.postMessage(data) };
  const control = startLocalCompileWorker(scope);
  parentPort.on('message', async data => {
    if (data.probe) {
      if (data.probe === 'dispose') control.dispose();
      const memory = await snapshot();
      const wasmBytes = [];
      for (const ref of memories) {
        const live = ref.deref();
        if (live) wasmBytes.push(live.buffer.byteLength);
        else memories.delete(ref);
      }
      parentPort.postMessage({ probe: data.probe, memory, wasmBytes, instances, disposed: control.disposed });
    } else scope.onmessage?.({ data });
  });
}

function fixture(corpus) {
  const probe = defineLocalComponent({
    id: 'soak/state-probe', name: 'state-probe', version: '1.0.0', form: 'leaf',
    protocol: 'reactive-md-component/v1', props: { 'state-key': { kind: 'string' } },
    capabilities: { interactive: true, static: true, ssr: true, offline: true },
  });
  const config = createLocalConfig({ components: [probe] });
  const options = { strict: true, markdownBreaks: true, config };
  const one = '<state-probe state-key="one">';
  const two = '<state-probe state-key="two">';
  const pair = one + '\n\n' + two;
  const swapped = two + '\n\n' + one;
  const definition = '[ref]: https://example.org';
  const openings = corpus === 'prose'
    ? ['Lead', 'Lead 🧪', 'Lead 🧪第二行', 'Lead字']
    : ['Lead.', 'Lead. 🧪', 'Lead. 🧪第二行', 'Lead.字'];
  const body = [
    '# Lab 00000', '<slider bind="n" label="Gain" initial="2" min="0" max="100">',
    'Paragraph 00000 with **bold**, *emphasis*, [external][ref], emoji 🧪 and 数学.',
    'Output {{ n * 2 }}.', pair,
    '| Label | Reading |\n| :---- | ------: |\n' + Array.from({ length: 12 }, (_, i) =>
      '| Row ' + i + ' | ' + (i === 6 ? 'cell-0' : i) + ' |').join('\n'),
    ...Array.from({ length: 6 }, (_, i) =>
      '## Group ' + i + '\n\nRead {{ n + ' + i + ' }}; [more][ref].\n\n- red\n- blue\n- green'),
    definition,
  ].join('\n\n');
  const shift = corpus === 'shift' || corpus === 'prose';
  const source = shift ? openings[0] + '\n\n' + body : body;
  function* edit() {
    if (shift) {
      // All suffix nodes are translated repeatedly; a token chain retaining
      // previous roots would retain hundreds of thousands of old objects.
      for (let revision = 1; ; revision++) {
        yield { revision, kind: 'shift', source: openings[revision % openings.length] + '\n\n' + body };
      }
    }
    let text = source;
    let serial = 0;
    for (let index = 0; ; index++) {
      // A 4-cycle repeat controls for natural warm-up of bounded value caches.
      const cycle = (corpus === 'repeat' ? index % 4 : index) + 1;
      const token = String(cycle).padStart(5, '0');
      const changes = [
        ['text', /Paragraph \d+/, 'Paragraph ' + token],
        ['unicode', '数学', '数学🙂'], ['undo', '数学🙂', '数学'],
        ['title', /Lab \d+/, 'Lab ' + token],
        ['label', /label="Gain\d*"/, 'label="Gain' + token + '"'],
        ['table', /cell-\d+/, 'cell-' + token],
        ['semantic', 'n * 2', 'n * ' + (cycle + 2)],
        ['error', 'n * ' + (cycle + 2), 'missing * 3'],
        ['repair', 'missing * 3', 'n * 2'],
        ['link', definition, '[ref]: https://example.com/' + token],
        ['invalidate', '[ref]: ', '[other]: '],
        ['restore', '[other]: https://example.com/' + token, definition],
        ['reorder', pair, swapped], ['delete', swapped, two],
        ['undo-delete', two, swapped], ['undo-order', swapped, pair],
        ['insert', '## Group 0', '## Added\n\nAnother paragraph.\n\n## Group 0'],
        ['remove', '## Added\n\nAnother paragraph.\n\n', ''],
        ['list', '- red', '- orange'], ['repair-list', '- orange', '- red'],
      ];
      for (const [kind, from, to] of changes) {
        const next = text.replace(from, to);
        assert.notEqual(next, text, kind);
        text = next;
        yield { revision: ++serial, kind, source: next };
      }
    }
  }
  return { options, probe, source, edit };
}

function oracle(source, options) {
  const session = createCompilerV2CompileSession();
  try {
    const result = session.compile(source, options, 'final');
    const analysis = analyzeLocalSource(source, options,
      { ...(result.ok ? { document: result.document } : {}), diagnostics: false });
    return { result, analysis };
  } finally { session.dispose(); }
}

function connection(counts) {
  const worker = new Worker(new URL(import.meta.url));
  let pending;
  let sample;
  let incremental;
  const adapter = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(request) {
      if ('edit' in request) counts.editRequests++;
      else counts.fullRequests++;
      worker.postMessage(request);
    },
    terminate() { void worker.terminate(); },
  };
  worker.on('error', error => {
    sample?.reject(error);
    pending?.reject(error);
    adapter.onerror?.(error);
  });
  worker.on('message', data => {
    if (data.probe) {
      const current = sample;
      sample = undefined;
      return current.resolve(data);
    }
    if (data.patch) {
      counts.patchResponses++;
      if (data.patch.document.prose) counts.compactResponses++;
      const translated = data.patch.document.nodes?.filter(node => node.subtree === true && node.shift) ?? [];
      const count = data.patch.document.prose ? data.patch.document.prose.ids.length - 1 : translated.length;
      if (count) {
        counts.translatedResponses++;
        counts.translatedSubtrees += count;
      }
    }
    incremental = data.incremental;
    adapter.onmessage?.({ data });
  });
  const scheduler = new LocalCompileScheduler({
    createWorker: () => adapter, shareResults: true, includeAuthorAnalysis: true,
    observer: { onTrace() {} },
    onResult(outcome) {
      const current = pending;
      pending = undefined;
      assert.ok(current, 'Unexpected result');
      current.resolve({ ...outcome, incremental });
    },
  });
  return {
    compile(source, options, documentId = 'soak') {
      assert.ok(!pending);
      return new Promise((resolveJob, reject) => {
        pending = { resolve: resolveJob, reject };
        scheduler.schedule(source, options, undefined, 'final', { documentId });
      });
    },
    async probe(probe) {
      assert.ok(!sample && !pending);
      const result = await new Promise((resolveJob, reject) => {
        sample = { resolve: resolveJob, reject };
        worker.postMessage({ probe });
      });
      return { ...result, host: await snapshot() };
    },
    dispose: () => scheduler.dispose(),
  };
}

async function run() {
  const edits = Number(process.argv[2] ?? 10_000);
  assert.ok(Number.isSafeInteger(edits) && edits >= 20 && edits % 20 === 0);
  const corpus = process.argv[4] ?? 'distinct';
  assert.ok(['repeat', 'distinct', 'shift', 'prose'].includes(corpus));
  const shift = corpus === 'shift' || corpus === 'prose';
  const output = resolve(process.argv[3] ?? 'artifacts/compiler-soak/node.json');
  const { source: initial, edit, probe, options } = fixture(corpus);
  const counts = { edits: 0, comparisons: 0, mismatches: 0, invalid: 0, stateChecks: 0,
    editRequests: 0, fullRequests: 0, patchResponses: 0, compactResponses: 0, translatedResponses: 0, translatedSubtrees: 0 };
  const history = [];
  const checkpoints = [];
  const maxima = { parse: null, semantic: null };
  const entries = { parse: null, semantic: null };
  const report = {
    status: 'running', started: new Date().toISOString(), targetEdits: edits, initialChars: initial.length, corpus,
    node: process.version, platform: process.platform, cpu: cpus()[0].model,
    ...identify(),
    method: 'One V3 Worker thread and one document. Fresh V2 session on every edit. deepStrictEqual complete public result (including diagnostics, source, phase status) and authoring analysis; timing, identity and transport metadata excluded. Two explicit GCs across event loop turns each isolate, bytes; host includes reference and runtime. RSS is process-wide, not additive.',
    counts, maxima, checkpoints, kinds: {}, routes: {},
  };
  await mkdir(dirname(output), { recursive: true });
  const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
  const connection1 = connection(counts);
  let runtime;
  let retired;
  let saved = 0;
  function stateHandle(key) {
    const node = runtime.document.nodes.find(n => n.attrs?.['state-key'] === key);
    return node && runtime.services.state.handle({ nodeId: node.id, component: probe.id, componentVersion: probe.version, stateKey: key });
  }
  async function verify({ source, kind, revision }) {
    const frame = await connection1.compile(source, options);
    assert.equal(frame.mode, 'worker');
    assert.equal(frame.incremental.backend, 'v3');
    assert.equal(frame.documentId, 'soak');
    const { result, analysis } = oracle(source, options);
    try {
      assert.deepStrictEqual(frame.result, result);
      assert.deepStrictEqual(frame.analysis, analysis);
    } catch (error) {
      counts.mismatches++;
      report.failure = { kind, revision, diff: error.message.slice(0, 3000) };
      throw error;
    }
    counts.comparisons++;
    if (revision) counts.edits++;
    report.kinds[kind] = (report.kinds[kind] ?? 0) + 1;
    const route = frame.incremental.route;
    report.routes[route] = (report.routes[route] ?? 0) + 1;
    for (const key of ['parse', 'semantic']) {
      const size = frame.incremental[key]?.entries;
      if (size !== undefined) {
        entries[key] = size;
        maxima[key] = Math.max(maxima[key] ?? 0, size);
        assert.ok(size <= (key === 'parse' ? 672 : 16_384), key + ' cache exceeds its configured limit');
      }
    }
    if (!result.ok) {
      assert.equal(kind, 'error', JSON.stringify(result.diagnostics));
      counts.invalid++;
      return;
    }
    assert.notEqual(kind, 'error');
    if (shift && revision % 500 === 1) {
      const doc = frame.result.document;
      history.push({ document: new WeakRef(doc), heading: new WeakRef(doc.nodes[1]),
        descendant: new WeakRef(doc.nodes[1].children[0]) });
    }
    if (runtime) assert.ok(updateLocalRuntime(runtime, frame.result.document).ok);
    else runtime = createLocalRuntime(frame.result.document, { documentId: 'soak' });
    const one = stateHandle('one');
    const two = stateHandle('two');
    if (!revision) { assert.ok(two.save(-1).ok); assert.ok(one.save(0).ok); }
    assert.equal(two.load()?.data, -1);
    if (kind === 'delete') {
      assert.equal(one, undefined);
      assert.equal(retired.save(999).ok, false);
      assert.equal(retired.load(), null);
    } else {
      assert.equal(one.load()?.data, saved);
      if (kind === 'reorder') {
        assert.ok(one.save(++saved).ok);
        retired = one;
      }
      if (kind === 'undo-delete') assert.equal(retired.save(999).ok, false);
    }
    counts.stateChecks++;
  }
  try {
    await verify({ source: initial, kind: 'open', revision: 0 });
    const stream = edit();
    const batch = Math.min(500, Math.max(10, Math.floor(edits / 10)));
    for (let i = 1; i <= edits; i++) {
      await verify(stream.next().value);
      if (i % batch === 0 || i === edits) {
        const row = { edit: i, entries: { ...entries }, ...await connection1.probe('sample') };
        if (history.length) {
          row.oldSamples = history.length;
          row.liveOld = Object.fromEntries(['document', 'heading', 'descendant'].map(key =>
            [key, history.filter(sample => sample[key].deref() !== undefined).length]));
        }
        checkpoints.push(row);
        console.log('edits', i, 'worker/host heap', row.memory.heapUsed, row.host.heapUsed, 'Wasm', row.wasmBytes);
        assert.deepEqual(row.wasmBytes.length, 1);
        assert.equal(row.instances, 1);
        await save();
      }
    }
    runtime.dispose();
    runtime = retired = undefined;
    report.disposed = await connection1.probe('dispose');
    assert.equal(report.disposed.disposed, true);
    // WeakRef cleanup is not guaranteed by a single collection. Retry on
    // fresh turns and report surviving weak references for investigation.
    for (let n = 0; n < 3 && report.disposed.wasmBytes.length; n++) {
      report.disposed = await connection1.probe('dispose');
    }
    assert.ok(counts.editRequests > 0 && counts.patchResponses > 0);
    assert.equal(counts.edits, edits);
    assert.equal(counts.comparisons, edits + 1);
    assert.equal(counts.invalid, shift ? 0 : edits / 20);
    if (corpus === 'prose') assert.equal(counts.compactResponses, edits);
    if (shift) {
      assert.equal(counts.translatedResponses, edits);
      assert.ok(counts.translatedSubtrees >= edits * 10);
    }
    assert.equal(counts.stateChecks, counts.comparisons - counts.invalid);
    const steady = checkpoints.filter(row => row.edit >= edits / 2);
    report.postWarmup = {};
    for (const [key, name] of [['memory', 'worker'], ['host', 'host']]) {
      const sizes = steady.map(row => row[key].heapUsed);
      report.postWarmup[name] = { startEdit: steady[0].edit, startBytes: sizes[0],
        endBytes: sizes.at(-1), deltaBytes: sizes.at(-1) - sizes[0],
        rangeBytes: Math.max(...sizes) - Math.min(...sizes) };
    }
    // On a repeated finite corpus the final high-water counts must not
    // keep growing. Heap deltas are observations, not a one-shot GC test.
    if (corpus === 'repeat' && edits >= 1_000) {
      assert.ok(steady[0].entries.semantic > 0 && steady[0].entries.parse > 0);
      for (const row of steady) assert.deepStrictEqual(row.entries, steady[0].entries);
    }
    report.status = 'passed';
  } finally {
    runtime?.dispose();
    connection1.dispose();
    report.finished = new Date().toISOString();
    if (report.status !== 'passed') report.status = 'failed';
    await save();
  }
}

if (isMainThread) await run();
else workerMain();

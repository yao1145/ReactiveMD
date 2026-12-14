// Diagnostic build only. Nothing here is imported by the production compiler.
// Compile is synchronous even for workers with an async precompiled loader.
// Restore the previous scope for nested calls and retain no source or IR.
let current;
let contexts = 0;
const pending = new WeakMap();
const epoch = () => performance.timeOrigin + performance.now();

function heap() {
  return globalThis.process?.memoryUsage?.().heapUsed ?? performance.memory?.usedJSHeapSize ?? null;
}

export function span(key) {
  if (!current) return noop;
  const { stages } = current;
  const parent = current.top;
  const frame = { child: 0 };
  current.top = frame;
  const start = performance.now();
  return () => {
    const duration = performance.now() - start;
    const record = stages[key] ??= { calls: 0, inclusiveMs: 0, selfMs: 0 };
    record.calls++;
    record.inclusiveMs += duration;
    record.selfMs += Math.max(0, duration - frame.child);
    if (parent) parent.child += duration;
    current.top = parent;
  };
}
function noop() {}

export function compile(session) {
  const previous = current;
  current = pending.get(session);
  const end = span('compile');
  return () => { end(); current = previous; };
}

export function rebuild(reason) {
  if (current) current.rebuild = reason;
}

// Use an ordinary facade, not a proxy that violates the invariants of frozen
// WebAssembly exports. Leave missing exports absent for the original ABI check.
export function wasm(api) {
  const wrapper = { ...api };
  for (const name of ['prepare_source', 'prepare_edit', 'prepare_forms', 'parse_edit', 'parse_document',
    'index_source', 'plan_components', 'records', 'reused_records', 'lexical_index', 'component_ops']) {
    if (typeof api[name] !== 'function') continue;
    const group = name.startsWith('prepare_') ? 'allocate' :
      ['records', 'reused_records', 'lexical_index', 'component_ops'].includes(name) ? 'read' : 'compute';
    wrapper[name] = (...args) => {
      const done = span('wasm.' + group);
      try { return api[name](...args); } finally { done(); }
    };
  }
  return wrapper;
}

function delta(after, before) {
  return after === undefined ? null : after - (before !== undefined && after >= before ? before : 0);
}

export function context(target, session) {
  const context = ++contexts;
  let active;
  let callback;
  return {
    get onmessage() { return callback; },
    set onmessage(fn) {
      callback = fn;
      target.onmessage = !fn ? null : event => {
        const req = event.data;
        if (!req || typeof req.id !== 'number') return fn(event);
        const receivedAt = epoch();
        const before = session.stats.wasm;
        const heapBefore = heap();
        active = {
          receivedAt, before, heapBefore, context, stages: {}, id: req.id,
          revision: req.revision, documentId: req.documentId, traceId: req.traceId,
          sourceRevision: req.sourceRevision, request: req.edit ? 'patch' : 'full',
          includeAuthorAnalysis: req.includeAuthorAnalysis === true,
        };
        pending.set(session, active);
        return fn({ data: { ...req, collectPerformance: true } });
      };
    },
    postMessage(response) {
      if (!active || active.id !== response.id) return target.postMessage(response);
      const { before, top: _top, ...trace } = active;
      active = undefined;
      pending.delete(session);
      const stats = response.incremental;
      const wasm = stats?.wasm;
      const route = stats?.route;
      const compiled = route !== 'precompiled' && response.ok;
      const fallbackDeltas = {};
      for (const [reason, count] of Object.entries(wasm?.fallbacks ?? {})) {
        const n = delta(count, before?.fallbacks?.[reason]);
        if (n) fallbackDeltas[reason] = n;
      }
      const detail = {
        ...trace, revision: response.revision ?? trace.revision,
        response: !response.ok ? 'failure' : response.patch ? 'patch' : response.flatResult ? 'flat' : 'full',
        backend: stats?.backend, route, fallbackReason: stats?.fallbackReason ?? response.code,
        fallbackDeltas,
        mode: compiled ? stats?.mode : undefined,
        rebuild: compiled ? stats?.sessionReason ?? trace.rebuild : undefined,
        scannedCodeUnits: compiled ? stats?.compiledCharacters : undefined,
        reusedBlocks: compiled ? stats?.reusedBlocks : undefined,
        semanticTasks: compiled ? stats?.semanticTasks : undefined,
        sessionStages: compiled ? stats?.stages : undefined,
        transferredCodeUnits: compiled ? delta(wasm?.transferredCodeUnits, before?.transferredCodeUnits) : 0,
        reusedRecords: compiled ? delta(wasm?.reusedRecords, before?.reusedRecords) : 0,
        linearMemoryBytes: wasm?.linearMemoryBytes ?? null,
        heapAfter: heap(),
        metrics: response.metrics,
        sentAt: epoch(),
      };
      return target.postMessage({ ...response, __rmdP4Trace: detail });
    },
  };
}

export function reconstruct(session, source, edit) {
  const start = performance.now();
  const next = source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
  const trace = pending.get(session);
  if (trace) trace.sourceSpliceMs = performance.now() - start;
  return next;
}

export function clear(session) {
  const trace = pending.get(session);
  if (trace) trace.clear = "options-or-document";
}

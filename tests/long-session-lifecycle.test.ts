import { describe, expect, it, vi } from 'vitest';
import { compileLocal, createLocalRuntime, updateLocalRuntime } from '../src';
import { createLocalRuntimeServices, type LocalComponentStateDocument } from '../src/runtime-services';
import { startLocalCompileWorkerWithSession } from '../src/compiler/transport/worker-handler';
import type { LocalCompileWorkerScope, LocalCompileWorkerResponse } from '../src/compiler/transport/worker';
import { createLocalCompileSession } from '../src/local/compilation/dispatch';

function documentFor(text: string) {
  const result = compileLocal(text);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

describe('long-lived previews', () => {
  it('prevents retired writers from replacing a newer sidecar, even via a newly requested handle', () => {
    const document = documentFor('<counter label="N">');
    const values: unknown[] = [];
    const storage = { read: () => null, write(sidecar: LocalComponentStateDocument) {
      values.push(Object.values(sidecar.records)[0]?.data);
    }, remove: () => values.push('removed') };
    const input = { nodeId: document.nodes[0].id, component: 'example/game', componentVersion: '1.0.0' };
    const options = { documentId: 'doc', componentStateStorage: storage };
    const first = createLocalRuntime(document, { ...options, componentStateWriteDelayMs: 60_000 });
    const registry = first.services!.state;
    const old = registry.handle(input);
    const listener = vi.fn();
    registry.subscribe(listener);
    expect(old.save(1).ok).toBe(true);
    expect(values).toEqual([]);
    first.dispose();
    first.dispose();
    expect(values).toEqual([1]);
    const second = createLocalRuntime(document, options);
    try {
      expect(second.services!.state.handle(input).save(2).ok).toBe(true);
      expect(old.save(3)).toMatchObject({ ok: false, diagnostics: [{ code: 'local.runtime.state.stale-handle' }] });
      expect(old.load()).toBeNull();
      old.clear();
      expect(registry.handle(input).save(4).ok).toBe(false);
      registry.clear(old.key);
      expect(registry.restore(registry.snapshot()).accepted).toEqual([]);
      registry.flush();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(values).toEqual([1, 2]);
    } finally { second.dispose(); }
  });

  it('preserves current writers across ordinary replacement, and never retires host-owned services', () => {
    const document = documentFor('<counter label="N">\n\nFirst');
    const services = createLocalRuntimeServices({ sourceDigest: 'external' });
    const input = { nodeId: document.nodes[0].id, component: 'example/game', componentVersion: '1.0.0' };
    const runtime = createLocalRuntime(document);
    const current = runtime.services!.state.handle(input);
    const shared = createLocalRuntime(document, { services });
    try {
      expect(updateLocalRuntime(runtime, documentFor('<counter label="N">\n\nSecond')).ok).toBe(true);
      expect(current.save(1).ok).toBe(true);
      const host = services.state.handle(input);
      shared.dispose();
      expect(host.save(2).ok).toBe(true);
      expect(host.load()?.data).toBe(2);
    } finally {
      runtime.dispose();
      shared.dispose();
      services.scheduler.dispose();
    }
  });

  it('preserves the classic legacy response and retires both legacy and named contexts exactly once', () => {
    const frames: LocalCompileWorkerResponse[] = [];
    const scope: LocalCompileWorkerScope = { onmessage: null, postMessage: frame => frames.push(frame) };
    const sessions: ReturnType<typeof createLocalCompileSession>[] = [];
    const stop = vi.fn();
    const control = startLocalCompileWorkerWithSession(scope, {}, () => {
      const session = createLocalCompileSession();
      vi.spyOn(session, 'dispose');
      sessions.push(session);
      return session;
    }, stop);
    const receive = scope.onmessage!;
    receive({ data: { id: 1, source: 'First' } });
    expect(frames[0]).toMatchObject({ id: 1, ok: true, result: { document: { source: 'First' } } });
    expect(frames[0]).not.toHaveProperty('documentId');
    expect(frames[0]).not.toHaveProperty('protocol');
    expect(frames[0]).not.toHaveProperty('revision');
    receive({ data: { id: 2, source: 'Second', documentId: 'doc', revision: 1 } });
    receive({ data: { control: 'dispose' } });
    control.dispose();
    control.cancelPreparation();
    receive({ data: { id: 3, source: 'Late' } });
    expect(control.disposed).toBe(true);
    expect(scope.onmessage).toBeNull();
    expect(frames).toHaveLength(2);
    expect(sessions).toHaveLength(2);
    for (const session of sessions) expect(session.dispose).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('revokes handles before a final delayed write can re-enter the registry', () => {
    const document = documentFor('<counter label="N">');
    const input = { nodeId: document.nodes[0].id, component: 'example/game', componentVersion: '1.0.0' };
    let writeAgain: () => void;
    const write = vi.fn(() => writeAgain());
    const runtime = createLocalRuntime(document, {
      documentId: 'doc', componentStateStorage: { read: () => null, write, remove: vi.fn() },
      componentStateWriteDelayMs: 60_000,
    });
    const registry = runtime.services!.state;
    const handle = registry.handle(input);
    const saves: boolean[] = [];
    writeAgain = () => {
      saves.push(handle.save(2).ok, registry.handle(input).save(3).ok);
      registry.flush();
    };
    expect(handle.save(1).ok).toBe(true);
    runtime.dispose();
    expect(write).toHaveBeenCalledOnce();
    expect(saves).toEqual([false, false]);
    expect(registry.diagnostics()).toEqual([]);
  });

  it('cancels evicted loads, requests a fresh base and ignores late completions after restart', async () => {
    const frames: LocalCompileWorkerResponse[] = [];
    const scope: LocalCompileWorkerScope = { onmessage: null, postMessage: frame => frames.push(frame) };
    const pending = new Map<string, { signal: AbortSignal; finish: () => void }>();
    const control = startLocalCompileWorkerWithSession(scope, {
      maxDocuments: 2,
      loadPrecompiled: (_id, source, signal) => new Promise<undefined>(resolve => {
        pending.set(source, { signal, finish: () => resolve(undefined) });
      }),
    }, () => createLocalCompileSession());
    const receive = scope.onmessage!;
    const full = (id: number, documentId: string, source: string) =>
      receive({ data: { id, documentId, revision: 1, source } });
    full(1, 'A', 'old A');
    full(2, 'B', 'old B');
    full(3, 'A', 'new A'); // Supersede A and make B least recently used.
    expect(pending.get('old A')!.signal.aborted).toBe(true);
    expect(pending.get('old B')!.signal.aborted).toBe(false);
    full(4, 'C', 'old C');
    expect(pending.get('old B')!.signal.aborted).toBe(true);
    expect(pending.get('new A')!.signal.aborted).toBe(false);
    receive({ data: { id: 5, documentId: 'B', baseRevision: 1, revision: 2,
      edit: { from: 0, to: 0, insert: '!' } } });
    expect(frames).toMatchObject([{ id: 5, ok: false, documentId: 'B', code: 'stale-base', retryFull: true }]);
    pending.get('new A')!.finish();
    await Promise.resolve();
    expect(frames[1]).toMatchObject({ id: 3, ok: true, result: { document: { source: 'new A' } } });
    control.dispose();
    expect(pending.get('old C')!.signal.aborted).toBe(true);
    const next = startLocalCompileWorkerWithSession(scope, {}, () => createLocalCompileSession());
    try {
      scope.onmessage!({ data: { id: 6, documentId: 'B', source: 'fresh B', revision: 1 } });
      for (const load of pending.values()) load.finish();
      await Promise.resolve();
      expect(frames.map(frame => frame.id)).toEqual([5, 3, 6]);
      expect(frames[2]).toMatchObject({ id: 6, ok: true, result: { document: { source: 'fresh B' } } });
    } finally { next.dispose(); }
  });

  it('exposes retained cache sizes only under explicit profiling, including cache hits', () => {
    const session = createLocalCompileSession();
    const options = { strict: false }; // Request the recovering document parser and its retained cache.
    const source = '<slider bind="n" label="N" initial="2">\n\n{{ n * 2 }}\n\nReference [doc][r].\n\n[r]: https://example.org';
    try {
      expect(session.compileShared(source, options, 'final', true).ok).toBe(true);
      const stats = session.stats;
      expect(stats.semantic?.entries).toBeGreaterThan(0);
      expect(stats.parse?.entries).toBeGreaterThan(0);
      session.compileShared(source, options, 'final', true);
      expect(session.stats.mode).toBe('cached');
      expect(session.stats.semantic).toEqual(stats.semantic);
      expect(session.stats.parse).toEqual(stats.parse);
      session.compileShared(source, options, 'final', false);
      expect(session.stats.semantic).toBeUndefined();
      expect(session.stats.parse).toBeUndefined();
      session.clear();
      expect(session.stats.semantic).toBeUndefined();
      expect(session.stats.parse).toBeUndefined();
    } finally { session.dispose(); }
  });
});

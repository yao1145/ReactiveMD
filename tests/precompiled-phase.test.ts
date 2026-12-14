import { describe, expect, it, vi } from 'vitest';
import {
  compileLocal, createLocalCompileSession, createLocalStateFile, createShareableHtml,
  readLocalPrecompiled, serializeLocalPrecompiled, startLocalCompileWorker,
  type LocalCompileOptions, type LocalCompileResponse, type LocalCompileWorkerScope,
} from '../src';
import { OFFLINE_IR_PIN, sealOfflineIr } from '../src/precompiled';

const source = '# Final\n\nA sentence';

describe('final result persistence', () => {
  for (const sourcePhase of [undefined, 'final'] as const) {
    for (const entry of ['single', 'session'] as const) {
      it(entry + ' / ' + (sourcePhase ?? 'implicit') + ': preserve the result and offline seal', async () => {
        const opts: LocalCompileOptions = sourcePhase ? { sourcePhase } : {};
        const session = createLocalCompileSession();
        try {
          const result = entry === 'single' ? compileLocal(source, opts) : session.compile(source, opts);
          if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
          expect(result.status).toBe(entry === 'session' && sourcePhase ? 'valid' : undefined);
          const file = await serializeLocalPrecompiled(result, opts);
          expect(await readLocalPrecompiled(file, source, opts)).toStrictEqual({ ok: true, result });
          expect(await readLocalPrecompiled(file, source, { ...opts, markdownBreaks: true }))
            .toEqual({ ok: false, reason: 'options' });
          const html = createShareableHtml({
            title: 'Final', source, compiled: result, compileOptions: opts,
            state: createLocalStateFile(result.document, result.document.initialState),
            css: 'body{}', staticMarkup: '<h1>Final</h1>', runtimeScript: OFFLINE_IR_PIN,
          });
          const payload = JSON.parse(html.split('data-reactive-md-auto>')[1].split('</script>')[0]);
          expect(payload.compileOptions.sourcePhase).toBe(sourcePhase);
          const seal = sealOfflineIr(result, source, payload.compileOptions);
          expect(seal).toBeDefined();
          expect(payload.precompiled).toEqual(seal!.file);
          expect(html).toContain(seal!.pin);
        } finally { session.dispose(); }
      });
    }
  }

  it('restores one-shot final IR in a Worker without losing explicit phase status', async () => {
    const opts = { sourcePhase: 'final' } as const;
    const single = compileLocal(source, opts);
    if (!single.ok) throw new Error('fixture');
    const file = await serializeLocalPrecompiled(single, opts);
    const responses: LocalCompileResponse[] = [];
    const scope: LocalCompileWorkerScope = { onmessage: null, postMessage: r => responses.push(r) };
    const loadPrecompiled = vi.fn(() => file);
    const worker = startLocalCompileWorker(scope, { loadPrecompiled });
    try {
      scope.onmessage!({ data: { id: 1, source, documentId: 'final', revision: 1, options: opts } });
      await vi.waitFor(() => expect(responses).toHaveLength(1));
      const response = responses[0];
      if (!response.ok) throw new Error(response.message);
      expect(response.metrics?.precompiledMs).toBeDefined();
      expect(response.result).toStrictEqual({ ...single, status: 'valid' });
      scope.onmessage!({ data: { id: 2, source, documentId: 'live', revision: 1, sourcePhase: 'streaming' } });
      await vi.waitFor(() => expect(responses).toHaveLength(2));
      expect(loadPrecompiled).toHaveBeenCalledTimes(1);
    } finally { worker.dispose(); }
  });

  it('never upgrades a partial or streaming snapshot to a trusted final result', async () => {
    const good = compileLocal(source);
    if (!good.ok) throw new Error('fixture');
    const partial = { ...good, status: 'partial' as const };
    await expect(serializeLocalPrecompiled(partial, { sourcePhase: 'final' })).rejects.toThrow();
    await expect(serializeLocalPrecompiled(good, { sourcePhase: 'streaming' })).rejects.toThrow();
    expect(sealOfflineIr(partial, source, { sourcePhase: 'final' })).toBeUndefined();
    expect(sealOfflineIr(good, source, { sourcePhase: 'streaming' })).toBeUndefined();
    const html = createShareableHtml({
      title: 'Stream', source, compiled: good, compileOptions: { sourcePhase: 'streaming' },
      state: createLocalStateFile(good.document, good.document.initialState),
      css: 'body{}', staticMarkup: '<h1>Stream</h1>', runtimeScript: OFFLINE_IR_PIN,
    });
    expect(html).not.toContain('"precompiled":');
  });
});

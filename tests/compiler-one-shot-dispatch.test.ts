import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileLocal, createLocalCompileSession, type CompilerReport } from '../src/local';
import * as sdk from '../src/compiler/frontends/wasm/sdk-one-shot';

const control = '<slider label="Volume" bind="n" initial="2">';
const planned = Array.from({ length: 160 }, (_, i) =>
  '<slider label="Control" bind="n' + i + '" initial="2">\n\nValue {{ n' + i + ' + 1 }}').join('\n\n');

afterEach(() => { vi.restoreAllMocks(); });

describe('synchronous one-shot frontend', () => {
  it('shares flat projections with the cold compiler and keeps public snapshots independent', () => {
    const project = vi.spyOn(sdk, 'compileSdkOneShot');
    for (const text of ['# Plain\n\nText', planned, control + '\n\n{{ missing }}']) {
      project.mockClear();
      const reports: CompilerReport[] = [];
      const result = compileLocal(text, undefined, { onBackend: report => reports.push(report) });
      expect(project).toHaveBeenCalledTimes(1);
      expect(project.mock.results[0].value).toBeDefined();
      expect(reports).toEqual([{ backend: 'v3', route: 'rust-blocks' }]);
      const js = compileLocal(text, undefined, { backend: 'v2' });
      expect(result).toStrictEqual(js);
      const cached = compileLocal(text);
      expect(cached).toStrictEqual(js);
      if (cached.ok) cached.document.nodes.length = 0;
      cached.diagnostics.length = 0;
      expect(compileLocal(text)).toStrictEqual(js);
    }
  });

  it('keeps configured, observed, streaming, session and JS calls out of the default specialization', () => {
    const project = vi.spyOn(sdk, 'compileSdkOneShot');
    const traces: string[] = [];
    const observed = compileLocal(control, { observer: { onTrace: event => { traces.push(event.type); } } });
    expect(observed.ok).toBe(true);
    expect(traces).toEqual(['compile-start', 'compile-end']);
    for (const options of [{ strict: false }, { limits: { maxSyntaxNodes: 1 } },
      { sourcePhase: 'streaming' as const }, { markdownBreaks: true }]) {
      const text = control + '\n\n{{ missing }}';
      expect(compileLocal(text, options)).toStrictEqual(compileLocal(text, options, { backend: 'v2' }));
    }
    const session = createLocalCompileSession();
    try {
      expect(session.compile(control).ok).toBe(true);
      expect(session.compile(control + '!').ok).toBe(true);
    } finally {
      session.dispose();
    }
    expect(compileLocal(control, undefined, { backend: 'v2' }).ok).toBe(true);
    expect(project).not.toHaveBeenCalled();
  });
});

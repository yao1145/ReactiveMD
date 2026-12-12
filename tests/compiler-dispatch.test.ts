import { describe, expect, it } from 'vitest';
import { compileLocal, createLocalCompileSession, type CompilerReport } from '../src/local';
import { createCompiler } from '../src/compiler';
import { createStandardCompiler } from '../src/compiler/standard';
import { createCompilerV2CompileSession } from '../src/compiler/v2';
import { createCompilerV3SessionWithModule } from '../src/compiler/v3-external';
import { readOfflineIr, sealOfflineIr } from '../src/precompiled';

const source = '# Heading\n\n<slider label="Count" bind="n" initial="2">\n\nTotal {{ n + 1 }}';

describe('public compiler dispatch', () => {
  it('keeps single-pass diagnostics, limits, option validation and mutable plain output independent of the backend', () => {
    const reports: CompilerReport[] = [];
    const policy = { onBackend: (data: CompilerReport) => reports.push(data) };
    const first = compileLocal(source, undefined, policy);
    expect(first.ok).toBe(true);
    expect(reports).toStrictEqual([{ backend: 'v3', route: 'rust-blocks' }]);
    const js = { backend: 'v2' as const };
    if (first.ok) first.document.nodes.length = 0;
    for (const text of [source, '{{ missing }}', '## Greek α🚀\r\n\r\nMalformed {{ name', '<div>Text</div>']) {
      for (const options of [undefined, { strict: false }, { limits: { maxSyntaxNodes: 1 } },
        { sourcePhase: 'streaming' as const }, { sourcePhase: 'final' as const }, { enableExtendedHtml: true }]) {
        const actual = compileLocal(text, options, policy);
        expect(actual).toStrictEqual(compileLocal(text, options, js));
      }
    }
    expect(reports.some(report => report.route === 'rust-index')).toBe(true);
    expect(compileLocal(source, undefined, { onBackend() { throw Error('ignored'); } }))
      .toStrictEqual(compileLocal(source, undefined, js));
  });

  it('keeps narrow capability sets, using only the lexical index', () => {
    for (const factory of [createCompiler, createStandardCompiler]) {
      const reports: CompilerReport[] = [];
      const compiler = factory(undefined, { onBackend: (data: CompilerReport) => reports.push(data) });
      const reference = factory(undefined, { backend: 'v2' });
      for (const text of ['# Heading', source, '{{ missing }}']) {
        expect(compiler.compile(text)).toStrictEqual(reference.compile(text));
      }
      expect(reports.map(r => r.route)).toEqual(['rust-index', 'rust-index', 'rust-index']);
    }
  });

  it('distinguishes the selected backend from per-revision work, including cached and failed revisions', () => {
    const automatic = createLocalCompileSession();
    const js = createCompilerV2CompileSession();
    try {
      for (const text of [source, source, source.replace('Heading', 'Edit 🎯'), source.replace('n +', 'missing +'), source]) {
        expect(automatic.compile(text)).toStrictEqual(js.compile(text));
        expect(automatic.stats.backend).toBe('v3');
        expect(js.stats.backend).toBe('v2');
      }
      automatic.clear();
      automatic.compile(source);
      expect(automatic.stats.route).toBe('rust-blocks');
      automatic.compile(source);
      expect(automatic.stats.route).toBe('cached');
      automatic.compile(source + '...', undefined, 'streaming');
      expect(automatic.stats.route).toBe('rust-index');
    } finally {
      automatic.dispose();
      js.dispose();
    }
    expect(() => automatic.compile(source)).toThrow(/disposed/);
  });

  it('falls back safely for a missing or invalid module and starts a fresh session after clear', () => {
    const wrongAbi = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
    for (const module of [null, wrongAbi]) {
      const session = createCompilerV3SessionWithModule(module);
      for (const text of [source, '{{ missing }}', source + '!']) {
        session.clear();
        expect(session.compile(text)).toStrictEqual(compileLocal(text, undefined, { backend: 'v2' }));
        expect(session.stats).toMatchObject({ backend: 'v2', route: 'js', fallbackReason: module ? 'wasm-init' : 'wasm-load' });
      }
      session.dispose();
    }
  });

  it('does not accept author-supplied IR in an unpinned runtime', () => {
    const result = compileLocal(source);
    const artifact = sealOfflineIr(result, source);
    expect(artifact?.pin).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(readOfflineIr(artifact?.file, source)).toBeUndefined();
    expect(sealOfflineIr(result, 'different')).toBeUndefined();
    expect(sealOfflineIr(compileLocal('{{ missing }}'), '{{ missing }}')).toBeUndefined();
  });
});

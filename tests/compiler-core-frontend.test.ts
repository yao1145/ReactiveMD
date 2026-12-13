import { describe, expect, it, vi } from 'vitest';
import { SharedCompileSession } from '../src/compiler/core/session/compile-session';
import { compileRevision, type CompilerFrontend } from '../src/compiler/core/session/compiler';
import { compileV2, javascriptFrontend } from '../src/compiler/frontends/javascript/compiler';

const text = '# Shared grammar\n\n<slider bind="n" initial="2">\n\nValue: {{ n + 1 }}';

describe('shared compiler frontend contract', () => {
  it('keeps the selected session when a projection declines a revision', () => {
    const initial = vi.fn(() => undefined);
    class DecliningSession extends SharedCompileSession {
      protected readonly frontend: CompilerFrontend = {
        backend: 'v3',
        document: javascriptFrontend.document,
        projection: { initial, advance: () => undefined },
      };
    }

    const session = new DecliningSession();
    const expected = compileV2(text).result;
    try {
      expect(session.compile(text)).toStrictEqual(expected);
      expect(initial).toHaveBeenCalledTimes(1);
      expect(session.stats).toMatchObject({ backend: 'v3', route: 'js' });
      expect(session.compile(text)).toStrictEqual(expected);
      expect(session.stats).toMatchObject({ backend: 'v3', route: 'cached' });
      expect(initial).toHaveBeenCalledTimes(1);
      session.clear();
      expect(session.compile(text)).toStrictEqual(expected);
      expect(initial).toHaveBeenCalledTimes(2);
    } finally {
      session.dispose();
    }
  });

  it('applies resource limits before attempting frontend projection', () => {
    const initial = vi.fn(() => undefined);
    const frontend: CompilerFrontend = {
      backend: 'v3', document: javascriptFrontend.document,
      projection: { initial, advance: () => undefined },
    };
    const options = { limits: { maxSyntaxNodes: 1 } };
    const actual = compileRevision(frontend, text, options).result;
    expect(actual.ok).toBe(false);
    expect(actual).toStrictEqual(compileV2(text, options).result);
    expect(initial).not.toHaveBeenCalled();
  });
});

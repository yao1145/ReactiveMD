import { describe, expect, it } from 'vitest';
import {
  LocalCompileSession,
  createCompilerV2CompileSession,
  createLocalCompileSession,
} from '../src/compiler/frontends/javascript/compile-session';

const source = '<input bind="value" label="Value" initial="Draft">\n\nCurrent value: {{ value }}.';

describe('default checkpoint compile session', () => {
  it('preserves both factory spellings and isolates public copies from the shared result', () => {
    expect(createLocalCompileSession).toBe(createCompilerV2CompileSession);
    const session = createLocalCompileSession();
    expect(session).toBeInstanceOf(LocalCompileSession);
    try {
      const shared = session.compileShared(source);
      expect(shared.ok).toBe(true);
      const copied = session.compile(source);
      expect(copied).toStrictEqual(shared);
      if (!copied.ok) throw new Error('Expected compiled document');
      copied.document.nodes[0].attrs!.label = 'changed';
      expect(session.compileShared(source)).toBe(shared);
      expect(session.compile(source)).toStrictEqual(shared);
      expect(session.stats.stages?.publicSnapshotMs).toBeGreaterThanOrEqual(0);
    } finally {
      session.dispose();
    }
  });

  it('keeps streaming separate, reports real work, and needs no idle preparation', async () => {
    const session = new LocalCompileSession();
    try {
      expect(session.compileShared(source, undefined, 'final', true)).toMatchObject({ ok: true, status: 'valid' });
      expect(session.stats).toMatchObject({ mode: 'full', sharedNodes: 0 });
      expect(session.stats.stages?.totalMs).toBeGreaterThanOrEqual(0);
      expect(session.stats.stages?.parseMs).toBeGreaterThanOrEqual(0);
      expect(session.stats.stages?.semanticMs).toBeGreaterThanOrEqual(0);
      expect(session.compileShared(source + '\n\n{{ unfinished', undefined, 'streaming')).toMatchObject({
        ok: true, status: 'partial',
      });
      expect(session.stats.mode).toBe('streaming');
      expect(session.compileShared(source, undefined, 'final', true)).toMatchObject({ ok: true, status: 'valid' });
      expect(session.stats).toMatchObject({ mode: 'cached', compiledBlocks: 0, compiledCharacters: 0 });
      expect(session.stats.sharedNodes).toBeGreaterThan(0);
      expect(session.hasPendingPreparation).toBe(false);
      expect(session.prepare()).toBe(false);
      expect(await session.prepareAsync()).toBe(false);
    } finally {
      session.dispose();
    }
  });
});

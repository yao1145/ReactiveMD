import { describe, expect, it } from 'vitest';
import { compileLocalTracked } from '../src/local/compiler-v2/document-compile';
import { compileLocalRecoveringTracked, compileLocalStreamingTracked } from '../src/local/compilation/streaming';
import { optionSourcePhase, withFinalStatus } from '../src/local/compilation/session/source-phase';
import { plainCompiledData } from '../src/local/transport/compiled-data';
import { createCompilerV2CompileSession } from '../src/local/compiler-v2/compile-session';
import {
  applyLocalResultPatch,
  diffSourceEdit,
  LOCAL_RESULT_PATCH_PROTOCOL,
} from '../src/local/transport/compile-patch';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../src/local/types';
import {
  startLocalCompileWorker,
  type LocalCompileWorkerResponse,
  type LocalCompileWorkerScope,
} from '../src/local/transport/worker';

function freshResult(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult {
  const effective = phase ?? optionSourcePhase(options);
  const reference = effective === 'streaming'
    ? compileLocalStreamingTracked(source, options)
    : options?.strict === false
      ? compileLocalRecoveringTracked(source, options, undefined, false)
      : compileLocalTracked(source, options);
  return plainCompiledData(withFinalStatus(reference.result, effective));
}

const source = [
  '<slider bind="people" label="People" initial="2" min="0" max="10">',
  '',
  '## Headcount',
  '',
  'Current headcount: {{ people }}.',
  '',
  '- one',
  '- two',
].join('\n');

const edited = source.replace('Current headcount: {{ people }}.', 'The current headcount is {{ people }}.');

describe('compiler V2 worker session', () => {
  it('matches a fresh session for implicit and explicit final compiles', () => {
    const session = createCompilerV2CompileSession();
    try {
      expect(session.compile(source)).toStrictEqual(freshResult(source));
      expect(session.compile(source, undefined, 'final')).toStrictEqual(freshResult(source, undefined, 'final'));
    } finally {
      session.dispose();
    }
  });

  it('reuses blocks across edits and still matches a fresh compile', () => {
    const session = createCompilerV2CompileSession();
    try {
      session.compileShared!(source);
      expect(session.stats.mode).toBe('full');
      session.compileShared!(source);
      expect(session.stats.mode).toBe('cached');
      expect(session.compileShared!(edited)).toStrictEqual(freshResult(edited));
      expect(session.stats.mode).toBe('incremental');
      expect(session.stats.reusedBlocks).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });

  it('compiles document-scoped syntax and caches the resulting revision', () => {
    const session = createCompilerV2CompileSession();
    const complex = 'First line\n<badge>Ready</badge> [site][ref].\n\n[ref]: /guide';
    try {
      const first = session.compileShared(complex);
      expect(first).toStrictEqual(freshResult(complex));
      expect(session.compileShared(complex)).toBe(first);
      expect(session.stats).toMatchObject({ mode: 'cached', compiledCharacters: 0 });
      expect(session.compileShared(source)).toStrictEqual(freshResult(source));
    } finally {
      session.dispose();
    }
  });

  it('reuses document-scoped Markdown across prose, table and fenced-code edits', () => {
    const source = [
      '> A quote on two lines', '> retains its context.', '',
      '# Heading', '', 'A paragraph with `inline code` and **emphasis**.', '',
      '| Language | Example |', '| --- | --- |', '| Python | `print(1)` shows a value |', '',
      '```python', 'print(1)', '```', '', 'The last paragraph.',
    ].join('\n');
    const session = createCompilerV2CompileSession();
    const first = session.compileShared(source);
    let text = source;
    for (const [before, after] of [
      ['# Heading', '# Heading revised'], ['emphasis**.', 'emphasis**. Revised'],
      ['shows a value', 'shows a new value'], ['\nprint(1)\n', '\nprint(42)\n'],
    ]) {
      text = text.replace(before, after);
      expect(session.compileShared(text)).toStrictEqual(freshResult(text));
      expect(session.stats.mode).toBe('incremental');
      expect(session.stats.compiledCharacters).toBeLessThan(text.length);
    }
    expect(first.ok && first.document.source).toBe(source);
    text = text.replace('print(42)', '```\nAn extra paragraph.');
    expect(session.compileShared(text)).toStrictEqual(freshResult(text));
    expect(session.stats.mode).toBe('full');
    session.dispose();
  });

  it('rebases declaration metadata when an isolated heading moves it', () => {
    const source = ['<!-- comment -->', '', '# Heading', '', '<const name="price" value="{{ 20 }}">', '',
      '<number bind="seats" label="Seats" initial="2">', '', 'Total: {{ seats * price }}.', '', 'Footer.'].join('\r\n');
    const session = createCompilerV2CompileSession();
    const before = session.compileShared(source);
    expect(before.ok).toBe(true);
    const updated = source.replace('# Heading', '# Heading revised');
    const after = session.compileShared(updated);
    expect(after).toStrictEqual(freshResult(updated));
    expect(session.stats.mode).toBe('incremental');
    expect(before).toStrictEqual(freshResult(source));
    expect(session.compileShared(updated.replace('Footer.', '[Footer]: /target'))).toStrictEqual(
      freshResult(updated.replace('Footer.', '[Footer]: /target')),
    );
    expect(session.stats.mode).toBe('full');
    session.dispose();
  });

  it('stabilizes streaming snapshots without replacing the final revision', () => {
    const session = createCompilerV2CompileSession();
    const partial = source + '\n\n<card> {{ pending';
    try {
      const final = session.compileShared(source);
      expect(session.compile(partial, undefined, 'streaming')).toStrictEqual(freshResult(partial, undefined, 'streaming'));
      expect(session.compile(partial, { sourcePhase: 'streaming' })).toMatchObject({ ok: true, status: 'partial' });
      expect(session.stats).toMatchObject({ mode: 'streaming', compiledCharacters: 0 });
      expect(session.compileShared(source)).toBe(final);
    } finally {
      session.dispose();
    }
  });

  it('revalidates options and phase on the same source', () => {
    const session = createCompilerV2CompileSession();
    const invalidPhase = 'undefined' as LocalSourcePhase;
    try {
      expect(session.compile(source).ok).toBe(true);
      expect(session.compile(source, { sourcePhase: invalidPhase })).toMatchObject({
        ok: false, diagnostics: [{ messageKey: 'local.options.invalid.source-phase' }],
      });
      expect(session.compile(source, undefined, invalidPhase)).toMatchObject({ ok: false, status: 'failed' });
      expect(session.compile(source, { sourcePhase: 'streaming' }, 'final')).toMatchObject({ ok: true, status: 'valid' });
      const options = { limits: { maxParseWork: 2 } };
      expect(session.compile(source, options)).toStrictEqual(freshResult(source, options));
      expect(session.compile(source, options)).toMatchObject({ ok: false, diagnostics: [{ code: 'local.budget' }] });
      expect(session.compile(source).ok).toBe(true);
      expect(session.compile(source, { limits: {} }).ok).toBe(true);
      const unknownLimit = { limits: { maxUnknown: 1 } } as unknown as LocalCompileOptions;
      expect(session.compile(source, unknownLimit)).toMatchObject({
        ok: false, diagnostics: [{ code: 'local.options.invalid' }],
      });
    } finally {
      session.dispose();
    }
  });

  it('rejects compiles after dispose', () => {
    const session = createCompilerV2CompileSession();
    session.dispose();
    expect(() => session.compileShared!(source)).toThrow(/disposed/);
  });

  it('reports a malformed source without disturbing the retained document', () => {
    const session = createCompilerV2CompileSession();
    try {
      const before = session.compileShared(source);
      expect(session.compile(null as unknown as string, undefined, 'final')).toMatchObject({
        ok: false, status: 'failed', diagnostics: [{ messageKey: 'local.parse.source' }],
      });
      expect(session.compileShared(source)).toBe(before);
    } finally {
      session.dispose();
    }
  });
});

interface FakeScope extends LocalCompileWorkerScope {
  responses: LocalCompileWorkerResponse[];
}

function createScope(): FakeScope {
  const scope: FakeScope = {
    onmessage: null,
    responses: [],
    postMessage(message: LocalCompileWorkerResponse): void {
      scope.responses.push(message);
    },
  };
  return scope;
}

function requestEvent(data: unknown): MessageEvent {
  return { data } as unknown as MessageEvent;
}

describe('default compile worker V2 session', () => {
  it.each([
    { before: source, after: edited },
    { before: 'See [guide][ref].\n\n[ref]: /guide', after: 'See [guide][ref].\n\n[ref]: /updated' },
  ])('answers full requests and patch edits for $before', ({ before, after }) => {
    const scope = createScope();
    const control = startLocalCompileWorker(scope);
    try {
      scope.onmessage!(requestEvent({ id: 1, source: before, protocol: LOCAL_RESULT_PATCH_PROTOCOL }));
      const first = scope.responses[0];
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const firstResponse = first as { result: LocalCompileResult; revision?: number };
      expect(firstResponse.result).toStrictEqual(freshResult(before));

      scope.onmessage!(requestEvent({
        id: 2,
        protocol: LOCAL_RESULT_PATCH_PROTOCOL,
        baseRevision: firstResponse.revision,
        revision: (firstResponse.revision ?? 0) + 1,
        edit: diffSourceEdit(before, after),
      }));
      const second = scope.responses[1];
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      const secondResponse = second as { result?: LocalCompileResult; patch?: Parameters<typeof applyLocalResultPatch>[1] };
      if (secondResponse.patch) {
        expect(applyLocalResultPatch(firstResponse.result, secondResponse.patch)).toStrictEqual(freshResult(after));
      } else if (secondResponse.result) {
        expect(secondResponse.result).toStrictEqual(freshResult(after));
      } else {
        throw new Error('The patch response carried neither a patch nor a result');
      }
    } finally {
      control.dispose();
    }
  });
});

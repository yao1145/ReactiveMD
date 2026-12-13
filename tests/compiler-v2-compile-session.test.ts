import { describe, expect, it } from 'vitest';
import { compileLocalTracked } from '../src/compiler/core/semantics/document-compile';
import { compileLocalRecoveringTracked, compileLocalStreamingTracked } from '../src/compiler/core/session/streaming';
import { optionSourcePhase, withFinalStatus } from '../src/compiler/core/session/source-phase';
import { plainCompiledData } from '../src/compiler/core/publication/compiled-data';
import { createCompilerV2CompileSession } from '../src/compiler/frontends/javascript/compile-session';
import { createLocalRuntime, updateLocalRuntime } from '../src/local/runtime/runtime';
import {
  applyLocalResultPatch,
  diffSourceEdit,
  LOCAL_RESULT_PATCH_PROTOCOL,
} from '../src/compiler/transport/compile-patch';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../src/local/types';
import {
  startLocalCompileWorker,
  type LocalCompileWorkerResponse,
  type LocalCompileWorkerScope,
} from '../src/compiler/transport/worker';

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
  it.each(['\n', '\r\n'])('keeps indented code context when editing across a blank line (%j)', newline => {
    const session = createCompilerV2CompileSession();
    const prefix = '    code' + newline.repeat(2);
    for (const tail of ['', '2', '2.', '2. ', '2. x', '1. x', '2) x', '    next', '2) x', 'Text']) {
      const text = prefix + tail;
      expect(session.compileShared(text), JSON.stringify(text)).toStrictEqual(freshResult(text));
    }
    session.dispose();
  });

  it('retains reference IDs outside a structural edit and rechecks a changed definition', () => {
    const session = createCompilerV2CompileSession();
    const initial = '[Link][docs]\n\nFirst paragraph\n\n[docs]: https://example.org/docs';
    session.compileShared(initial);
    const split = initial.replace('First paragraph', 'First\n\nparagraph');
    expect(session.compileShared(split)).toStrictEqual(freshResult(split));
    expect(session.stats.mode).toBe('incremental');
    const renamed = split.replace('[docs]:', '[other]:');
    expect(session.compileShared(renamed)).toStrictEqual(freshResult(renamed));
  });

  it('moves validation diagnostics after whitespace edits at a macro boundary', () => {
    const session = createCompilerV2CompileSession();
    const initial = ['<!-- reactive-md: local-draft-4 + macros -->', '',
      '<macro name="greeting">', 'Hello', '</macro>', '', '<use macro="greeting">', '',
      '<number bind="n" label="N" initial="1">', '',
      '<validation when="{{ n > 2 }}" message="Too low" fields="n">'].join('\r\n');
    const first = session.compileShared(initial);
    if (!first.ok) throw new Error(JSON.stringify(first.diagnostics));
    const runtime = createLocalRuntime(first.document);
    expect(runtime.validate()).toHaveLength(1);
    for (const gap of [' ', ' \t', ' \t\r\n', '\r\n\r\n', '']) {
      const text = initial.replace('</macro>', '</macro>' + gap);
      const result = session.compileShared(text);
      expect(result).toStrictEqual(freshResult(text));
      expect(session.stats.compiledCharacters).toBeLessThan(12);
      if (!result.ok) throw new Error('Expected a valid document');
      expect(updateLocalRuntime(runtime, result.document).ok).toBe(true);
      const expected = createLocalRuntime(result.document);
      expect(runtime.validate()).toStrictEqual(expected.validate());
      expected.dispose();
    }
    runtime.dispose();
  });

  it.each(['', '<!-- mixed -->\r\n\r\n'])('splices structural edits and restores a rejected table edit %s', prefix => {
    const session = createCompilerV2CompileSession();
    let text = prefix + ['# Title', '', 'First paragraph', '', 'Second paragraph', '',
      '<table key="id" bind="selected">', '| id | Amount |', '| --- | --- |', '| first | 123 |',
      '</table>', '', 'Footer.'].join('\r\n');
    const initial = text;
    const snapshot = session.compileShared(text);
    for (const [find, replacement] of [
      ['First paragraph', 'First\r\n\r\nparagraph'],
      ['paragraph\r\n\r\nSecond', 'paragraph Second'],
      ['# Title', ' # Title'],
      ['| id |', '| |id |'],
      ['| |id |', '| id |'],
      ['Footer.', 'Footer **emphasis**.'],
    ]) {
      text = text.replace(find, replacement);
      const result = session.compileShared(text);
      expect(result).toStrictEqual(freshResult(text));
      expect(result.ok).toBe(replacement !== '| |id |');
      expect(session.stats.compiledCharacters).toBeLessThan(text.length);
    }
    expect(snapshot).toStrictEqual(freshResult(initial));
  });

  it('keeps parse diagnostics in document coordinates and repairs an attribute separator', () => {
    const session = createCompilerV2CompileSession();
    const initial = '<!-- comment -->\n\n😀\n\n<number bind="n" label="N" initial="2">\n\nFooter.';
    session.compileShared(initial);
    for (const separator of ['!', '?', '  ']) {
      const text = initial.replace(' label=', separator + ' label=');
      expect(session.compileShared(text)).toStrictEqual(freshResult(text));
      expect(session.stats.mode).toBe('incremental');
    }
  });

  it('rechecks comment boundaries when the closing marker breaks', () => {
    const session = createCompilerV2CompileSession();
    const initial = '#<!-- test -->\n\n# Heading\n\n<number bind="n" label="N" initial="2">';
    session.compileShared(initial);
    const broken = initial.replace('-->', '--   >');
    expect(session.compileShared(broken)).toStrictEqual(freshResult(broken));
  });

  it.each(['streaming', 'final'] as const)('retains clean %s fragments until recovery needs literal ranges', phase => {
    const session = createCompilerV2CompileSession();
    const options = { strict: false };
    const initial = '<!-- comment -->\n\n# Title\n\nParagraph\n\nFooter';
    session.compileShared(initial, options, phase);
    for (const replacement of ['Para\n\ngraph', '<panel>\nText', 'Repaired']) {
      const text = initial.replace('Paragraph', replacement);
      expect(session.compileShared(text, options, phase)).toStrictEqual(freshResult(text, options, phase));
      if (replacement.startsWith('Para')) expect(session.stats.compiledCharacters).toBeLessThan(text.length);
    }
  });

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

  it('reparses quote content and individual rows in a document-scoped revision', () => {
    const table = ['| Item | Value |', '| --- | --- |', ...Array.from({ length: 500 }, (_, i) =>
      `| Row ${i} | A markdown cell with \`inline code\` and **emphasis** |`)].join('\r\n');
    const source = ['> Read [the guide](/guide).', '> Start with this example.', '', table, '', 'Footer.'].join('\r\n');
    const session = createCompilerV2CompileSession();
    expect(session.compileShared(source).ok).toBe(true);
    const quoted = source.replace('this example', 'that example');
    expect(session.compileShared(quoted)).toStrictEqual(freshResult(quoted));
    expect(session.stats.mode).toBe('incremental');
    const row = quoted.replace('| Row 250 |', '| Row 250 revised |');
    expect(session.compileShared(row)).toStrictEqual(freshResult(row));
    expect(session.stats).toMatchObject({ mode: 'incremental', compiledBlocks: 1 });
    expect(session.stats.compiledCharacters).toBeLessThan(150);
  });

  it('reuses document syntax while validating component attributes and body edits', () => {
    const source = ['<!-- comment -->', '', '<number bind="seats" label="Seats" initial="2" max="5">', '',
      '<card title="Summary">', '', 'Current seats: {{ seats }}.', '', '</card>', '', 'Footer.'].join('\n');
    const session = createCompilerV2CompileSession();
    expect(session.compileShared(source).ok).toBe(true);
    let text = source.replace('Footer.', 'End of document.');
    const proseEdit = session.compileShared(text);
    expect(proseEdit).toStrictEqual(freshResult(text));
    text = text.replace('label="Seats"', 'label="Available seats"');
    const labelEdit = session.compileShared(text);
    expect(labelEdit).toStrictEqual(freshResult(text));
    expect(session.stats.mode).toBe('incremental');
    if (!proseEdit.ok || !labelEdit.ok) throw new Error('Expected compiled documents');
    expect(labelEdit.document.bindings).toBe(proseEdit.document.bindings);
    for (const [before, after] of [
      ['initial="2"', 'initial="3"'],
      ['Current seats', 'Remaining seats'], ['initial="3"', 'initial="9"'], ['initial="9"', 'initial="4"'],
    ]) {
      text = text.replace(before, after);
      expect(session.compileShared(text)).toStrictEqual(freshResult(text));
      expect(session.stats.mode).toBe('incremental');
    }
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

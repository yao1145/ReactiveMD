import { describe, expect, it } from 'vitest';
import { createCompilerV2CompileSession, createLocalCompileSession } from '../src/compiler/session';

const control = '<slider bind="n" label="Price" initial="2" min="0" max="5">';
const use = 'Read [this][source] first.';
const definition = '[source]: https://example.com "Source"';
const changed = '[SOURCE]: https://other.org/path "A title"';
const alternate = '[source]: /second "Fallback"';
const options = { strict: true, markdownBreaks: true } as const;

function reference(source: string) {
  const js = createCompilerV2CompileSession();
  try {
    return js.compile(source, options, 'final');
  } finally {
    js.dispose();
  }
}

describe('incremental document references', () => {
  it.each(['\n', '\r\n', '\r'])('reindexes distant uses without mutating snapshots (%j)', eol => {
    const session = createLocalCompileSession();
    const format = (...parts: string[]) => parts.join(eol + eol) + eol;
    const source = (line: string, suffix = 'Last') => format(
      '## First', use, control, 'Result {{ n + 1 }}', use, line, '## Next', '![photo][source]', use, suffix,
    );
    try {
      const retained = [];
      const snapshots = [];
      for (const line of [definition, changed, changed + '-invalid', changed, '[other]: /short', definition]) {
        const text = source(line);
        const actual = session.compileShared!(text, options, 'final', true);
        const expected = reference(text);
        expect(actual).toStrictEqual(expected);
        retained.push(actual);
        snapshots.push(expected);
        expect(session.stats.backend).toBe('v3');
        if (retained.length === 2) {
          expect(session.stats.route).toBe('presentation');
          expect(session.stats.compiledBlocks).toBe(1);
        }
        if (retained.length > 2) {
          expect(session.stats.mode).toBe('incremental');
          expect(session.stats.reusedBlocks).toBeGreaterThan(0);
        }
      }
      for (const text of [source(definition, 'Last changed'), source(definition).replace('n + 1', 'missing + 2'),
        source(definition).replace('n + 1', 'n + 2')]) {
        expect(session.compile(text, options, 'final')).toStrictEqual(reference(text));
      }
      expect(retained).toStrictEqual(snapshots);
    } finally {
      session.dispose();
    }
  });

  it('retains only unchanged published subtrees across a checkpoint and reference recovery', () => {
    const session = createLocalCompileSession();
    const text = (line: string) => ['## First', use, control, 'Result {{ n + 1 }}', use, line].join('\n\n');
    try {
      const initial = session.compileShared!(text(definition), options, 'final');
      if (!initial.ok) throw Error('expected successful compilation');
      for (const line of [changed, changed + '-bad', changed]) {
        const current = session.compileShared!(text(line), options, 'final');
        expect(current).toStrictEqual(reference(text(line)));
        if (!current.ok) throw Error('expected successful compilation');
        expect(current.document.nodes[0]).toBe(initial.document.nodes[0]);
        expect(current.document.nodes[2]).toBe(initial.document.nodes[2]);
      }
      expect(initial).toStrictEqual(reference(text(definition)));
    } finally {
      session.dispose();
    }
  });

  it('keeps duplicate order and ID shifts across the edited definition', () => {
    const session = createLocalCompileSession();
    try {
      for (const [left, right] of [[definition, alternate], [definition + '-bad', alternate],
        [changed, alternate], [alternate, changed], [alternate, '[other]: /alt'], [alternate + '-bad', changed]]) {
        const text = ['[source]', left, control, use, '[source][]', right, 'End'].join('\n\n');
        expect(session.compile(text, options, 'final')).toStrictEqual(reference(text));
      }
    } finally {
      session.dispose();
    }
  });

  it.each(['- [text][source]', '> [source]', '~~~md\n[source]\n~~~', '| A |\n| - |\n| [source] |',
    '<panel>\n\n[text][source]\n\n</panel>', '[**bold**][source] 😀', '[source] {{ missing }}'])(
    'keeps the document grammar authoritative for %s', block => {
      const session = createLocalCompileSession();
      try {
        for (const line of [definition, definition + '-bad', changed, '[source]: /alternate\n"Title"', definition]) {
          const text = [block, control, use, line].join('\n\n');
          expect(session.compile(text, options, 'final')).toStrictEqual(reference(text));
        }
      } finally {
        session.dispose();
      }
    },
  );

  it('does not miss a multiline title exposed by deleting an inline title', () => {
    const session = createLocalCompileSession();
    try {
      for (const line of ['[source]: /a "First"', '[source]: /a', '[source]: /b "Restored"']) {
        const text = [use, control, line + '\n"Next"'].join('\n\n');
        expect(session.compile(text, options, 'final')).toStrictEqual(reference(text));
      }
    } finally {
      session.dispose();
    }
  });
});

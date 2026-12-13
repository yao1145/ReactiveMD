import { describe, expect, it } from 'vitest';
import { createCompilerV2CompileSession, createLocalCompileSession } from '../src/compiler/session';
import { createLocalConfig } from '../src/sdk/config';
import { defineLocalTheme } from '../src/sdk/theme';

const theme = defineLocalTheme({
  id: 'example/paper', name: 'paper', version: '1.0.0',
  css: [{ id: 'tokens', css: '[data-rmd-theme="paper"] { --ink: #111111; }' }],
});
const options = { config: createLocalConfig({ themes: [theme] }), strict: true, markdownBreaks: true };
const header = '<theme name="paper">';
const control = '<slider bind="n" label="N" initial="2" min="0" max="10">';
const definition = '[id]: /first "Note"';
const lines = ['## Title', '[read][id]', control, 'Value {{ n + 1 }}.', definition];
const js = (source: string) => {
  const oracle = createCompilerV2CompileSession();
  try { return oracle.compile(source, options, 'final'); } finally { oracle.dispose(); }
};

describe('theme prologue and document reference edits', () => {
  it.each(['\n', '\r\n'])('retains a validated prologue and its reserved IDs with %j', eol => {
    for (const eof of ['', eol, eol + eol]) {
      const session = createLocalCompileSession();
      const source = [header, ...lines].join(eol + eol) + eof;
      const invalid = source.replace(definition, definition + '-bad');
      const renamed = source.replace('[id]:', '[other]:');
      const expected = js(source);
      try {
        const initial = session.compileShared!(source, options, 'final');
        expect(initial).toStrictEqual(expected);
        for (const updated of [invalid, source, renamed, source]) {
          const result = session.compileShared!(updated, options, 'final');
          expect(result).toStrictEqual(js(updated));
          expect(session.stats.backend).toBe('v3');
          expect(session.stats.route).toBe('shared-edit');
          expect(session.stats.compiledBlocks).toBe(2);
          expect(session.stats.reusedBlocks).toBeGreaterThan(0);
          if (!result.ok) throw Error('Expected a valid document');
          expect(result.document.themeRange).toEqual({ start: 0, end: header.length });
        }
        expect(initial).toStrictEqual(expected);
      } finally { session.dispose(); }
    }
  });

  it('keeps distant duplicate definitions and suffix IDs aligned', () => {
    const session = createLocalCompileSession();
    const source = [header, definition, ...lines.slice(0, -1), '[id]: /other', '![image][id]', '## End'].join('\n\n');
    try {
      for (const text of [source, source.replace(definition, definition + '-bad'),
        source.replace('[id]: /first', '[moved]: /first'), source]) {
        expect(session.compileShared!(text, options, 'final')).toStrictEqual(js(text));
      }
    } finally { session.dispose(); }
  });

  it.each([
    '<theme name="unknown">\n\n',
    '<!-- reactive-md: local-draft-4 + macros -->\n\n' + header + '\n\n',
    header + '\n',
    header + '\r\n\n',
    header + '\n\n<panel>\n\n[read][id]\n\n</panel>\n\n',
    header + '\n\n{{ missing }}\n\n',
    header + '\n\n<div><em>HTML</em></div>\n\n',
    header + '\n\nA <span>span</span>.\n\n',
    header + '\n\n<iframe src="https://example.org"></iframe>\n\n',
    header + '\n\n<opaque-unknown>\n\n',
    header + '\n\n> [read][id]\n\n',
  ])('leaves uncertain or diagnostic contexts to the grammar: %s', prefix => {
    const session = createLocalCompileSession();
    const source = prefix + lines.join('\n\n');
    try {
      for (const text of [source, source + '-bad']) {
        expect(session.compileShared!(text, options, 'final')).toStrictEqual(js(text));
      }
      expect(session.stats.route).not.toBe('shared-edit');
    } finally { session.dispose(); }
  });

  it('does not reuse a moved, edited or reintroduced theme prologue', () => {
    const session = createLocalCompileSession();
    const source = [header, ...lines].join('\n\n');
    try {
      for (const text of [source, source.replace('paper', 'other') + '-bad',
        source.replace('\n\n', '\n') + '-bad', source.slice(header.length + 2), source]) {
        expect(session.compileShared!(text, options, 'final')).toStrictEqual(js(text));
      }
    } finally { session.dispose(); }
  });
});

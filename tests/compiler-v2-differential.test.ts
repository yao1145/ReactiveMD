import { describe, expect, it } from 'vitest';
import { compileLocalTracked } from '../src/local/compiler-v2/document-compile';
import { plainCompiledData } from '../src/local/transport/compiled-data';
import { compileV2, createCompilerV2Session } from '../src/local/compiler-v2/compiler';
import type { LocalCompileOptions } from '../src/local/types';
import corpus from './fixtures/compiler-v2-corpus.json';

function compileLocal(source: string, options?: LocalCompileOptions) {
  return plainCompiledData(compileLocalTracked(source, options).result);
}

type Outcome = ReturnType<typeof compileV2>;

function check(
  label: string,
  expected: ReturnType<typeof compileLocal>,
  actual: Outcome,
): void {
  expect(actual.supported, label).toBe(true);
  if (actual.supported) expect(actual.result, label).toStrictEqual(expected);
}

describe('V2 compiler syntax and IR parity', () => {
  it.each(corpus.cases)('$name', ({ name, source, options, ok, diagnostic, recovery }) => {
    const expected = compileLocal(source, options);
    expect(expected.ok).toBe(ok);
    if (diagnostic) expect(expected.diagnostics.map(item => item.code)).toContain(diagnostic);
    if (recovery) expect(expected.recoveries?.map(item => item.code)).toContain(recovery);
    check(name, expected, compileV2(source, options));
    check(`${name} (session)`, expected, createCompilerV2Session(source, options).compile());
  });

  it('keeps diagnostic and recovery ranges in raw UTF-16 coordinates', () => {
    const source = '🚀 前文\r\n\r\n<card>\n文字\r\n\r\n## 后续\n\n后文';
    const options: LocalCompileOptions = { strict: false };
    const expected = compileLocal(source, options);
    const start = source.indexOf('<card>');
    const end = source.indexOf('## 后续');
    expect(expected.ok).toBe(true);
    expect(expected.recoveries).toMatchObject([{
      code: 'local.recovery.unclosed',
      causeRange: { start, end: start + '<card>'.length },
      affectedRange: { start, end },
      boundary: 'heading',
    }]);
    expect(expected.diagnostics).toContainEqual(expect.objectContaining({
      code: 'local.recovery.unclosed',
      range: { start, end: start + '<card>'.length },
      line: 3,
      column: 1,
    }));
    check('raw UTF-16 recovery ranges', expected, compileV2(source, options));
  });

  it.each([
    '<badge tone="success">Ready</badge>',
    '# Build\n\n<badge>**Ready**</badge>  \n\n<badge></badge>\n\n# Next',
    '<panel>\n<badge tone="success">Ready</badge>\n\n</panel>',
  ])('keeps the paragraph wrapper and reserved IDs for a standalone inline component %s', source => {
    check('standalone inline component', compileLocal(source), compileV2(source));
  });

  it.each([
    'First line\n<badge>Ready</badge>',
    '<badge>Ready</badge>\nContinuation',
  ])('keeps inline components in a multiline paragraph %s', source => {
    check('inline component in a paragraph', compileLocal(source), compileV2(source));
  });

  it.each([
    ['footnotes and definitions', 'A note[^note]. [Link][reference].\n\n[^note]: A **footnote**.\n\n[reference]: /docs "Docs"'],
    ['loose and lazy list items', '1. First\n\n   Second paragraph\n\n   > Nested quote\n2. Last\ncontinuation'],
    ['indented and unclosed code', '    {{ literal }}\n\nOther\n\n~~~md\n<card>literal</card>'],
    ['inline native HTML and autolinks', 'A <b>bold</b> word, <local@example.com>, and <img alt="Photo" src="/photo.png">.'],
    ['native HTML table', '<table><thead><tr><th>Value</th></tr></thead><tbody><tr><td>2</td></tr></tbody></table>'],
    ['multiline attributes and inline components', '<number\n  bind="count"\n  label="Count"\n  initial="2">\n\nThe <badge>label</badge> and {{ count }}.'],
    ['inline component in a quote continuation', '> Quote\r\n<badge>Ready</badge>'],
    ['inline component in a list continuation', '- [x] Task\n<badge>Ready</badge>'],
    ['inline component in a table continuation', '| A | B |\n| - | - |\n| 1 | 2 |\n<badge>Ready</badge>'],
    ['author styles', '<style>p { color: red; }</style>\n\nAn authored paragraph.'],
    ['macro expansion', '<!-- reactive-md: local-draft-4 + macros -->\n<use macro="greeting">\n<macro name="greeting">\n**Hi**\n</macro>'],
    ['named and numeric character references in attributes', '<number bind="n" label="Caf&#233; &copy; &amp; tea" initial="2">'],
    ['component source alias', '<slider label="Label" initial="2">\n\nNext'],
    ['malformed attribute', '<slider label="broken" label="duplicate" initial="2">'],
    ['nested inline code emphasis', 'This ***`code`*** and _more_.'],
    ['trailing spaces on a heading', '## Heading   \n\nText'],
  ])('compiles %s with identical IDs, fields and diagnostics', (label, source) => {
    check(label, compileLocal(source), compileV2(source));
  });

  it.each(corpus.traces)('$name', ({ name, source, options, edits }) => {
    let revision = source;
    const session = createCompilerV2Session(revision, options);
    const verify = (step: string, incremental: Outcome) => {
      const expected = compileLocal(revision, options);
      const cold = compileV2(revision, options);
      check(`${name} ${step} (cold)`, expected, cold);
      check(`${name} ${step} (session)`, expected, incremental);
      expect(incremental.supported, `${name} ${step} warm/cold coverage`).toBe(cold.supported);
      if (cold.supported && incremental.supported) {
        expect(incremental.result).toStrictEqual(cold.result);
      }
    };

    verify('initial', session.compile());
    for (const [index, { before, insert }] of edits.entries()) {
      const from = revision.indexOf(before);
      expect(from, `edit ${index + 1} of ${name}: ${before}`).toBeGreaterThanOrEqual(0);
      expect(revision.lastIndexOf(before), `unique edit ${index + 1} of ${name}`).toBe(from);
      const to = from + before.length;
      revision = revision.slice(0, from) + insert + revision.slice(to);
      verify(`edit ${index + 1}`, session.edit(from, to, insert));
    }
  });
});

import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { compileV2, createCompilerV2Session } from '../src/compiler/frontends/javascript/compiler';

const control = '<slider bind="gain" label="Gain" initial="2">';
const reference = 'A [cross reference][Source] remains valid.';
const definition = '[source]: https://example.com/a "Source"';

describe('V2 checkpoint Markdown references', () => {
  it.each(['\n', '\r\n', '\r'])('preserves the full strict IR with line separator %j', br => {
    const source = [control, reference, definition].join(br + br);
    const candidate = compileV2(source);
    expect(candidate.work.scope).toBeUndefined();
    expect(candidate.result).toStrictEqual(compileLocal(source));
    expect(candidate.result).toMatchObject({ ok: true, document: { nodes: [
      { type: 'component' }, { type: 'paragraph', children: [
        { type: 'text' }, { type: 'linkReference', children: [{ type: 'text', value: 'cross reference' }] }, { type: 'text' },
      ] }, { type: 'definition', url: 'https://example.com/a', title: 'Source' },
    ] } });
  });

  it.each([
    [reference, '~~~md\n' + definition + '\n~~~'],
    [reference, '<panel>\n\n' + definition + '\n\n</panel>'],
    [reference, 'Paragraph continues\n' + definition],
    [reference, definition + '\n "continued title"'],
    [reference, definition + '\u2028A logical line still has more data'],
    [reference + '\u2028', definition],
    ['![image][source]', definition],
    ['A [shortcut][source] with [extra].', definition],
    ['www.example.com [link][source]', definition],
    ['<panel>\n\n' + reference + '\n\n</panel>', definition],
    [reference, '[source]: /relative'],
    ['Heading\n' + definition, reference],
  ])('falls back instead of guessing local scope or remark semantics for %s / %s', (left, right) => {
    const source = [control, left, right].join('\n\n');
    const candidate = compileV2(source);
    expect(candidate.work.scope).toBe('document');
    expect(candidate.result).toStrictEqual(compileLocal(source));
  });

  it('rechecks previous reference uses when a definition is edited', () => {
    const source = [control, reference, definition].join('\n\n');
    const start = source.lastIndexOf('[source]');
    const session = createCompilerV2Session(source);
    expect(session.compile().result).toStrictEqual(compileLocal(source));
    const renamed = session.edit(start, start + 8, '[other]');
    expect(renamed.result).toStrictEqual(compileLocal(source.replace(definition, definition.replace('source', 'other'))));
    const restored = session.edit(start, start + 7, '[source]');
    expect(restored.result).toStrictEqual(compileLocal(source));
    expect(restored.work.reusedSpans).toBe(0);
  });
});


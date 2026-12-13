import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createCompilerV2CompileSession } from '../src/compiler/frontends/javascript/compile-session';

function generatedFixture(): string {
  const pieces = [
    '<number bind="item" label="Global item" initial="7">',
    '<number bind="tariff" label="Tariff" initial="3">',
    ...Array.from({ length: 24 }, (_, i) => '<slider bind="amount' + i + '" label="Amount ' + i + '" initial="2">'),
    '<const name="amounts" value="{{ [1, 2] }}">',
    '<const name="months" value="{{ [\'Jan\', \'Feb\'] }}">',
  ];
  for (const kind of ['string', 'number', 'string', 'number']) {
    const rows = kind === 'number' ? 'amounts' : 'months';
    const price = kind === 'number' ? 'tariff * (item + index)' : 'tariff * (len(item) + index)';
    const columns = [
      '<column label="Item" value="{{ item }}">',
      '<column label="Price" value="{{ ' + price + ' }}">',
    ].join('\n');
    pieces.push('<data-table label="Rows" rows="{{ ' + rows + ' }}" key="{{ item }}" max-rows="2">\n' + columns + '\n</data-table>');
    pieces.push('<chart kind="bar" title="Rows chart" rows="{{ ' + rows + ' }}" x="Item" y="Price" max-rows="2">\n' + columns + '\n</chart>');
  }
  return pieces.join('\n\n');
}

describe('mixed generated-component scopes', () => {
  it('keeps both row types, global reads and item shadowing through the V2 worker entry', () => {
    const source = generatedFixture();
    const expected = compileLocal(source);
    expect(expected.diagnostics).toEqual([]);
    expect(expected.ok).toBe(true);
    if (!expected.ok) return;
    expect(expected.document.usedComponents).toEqual(expect.arrayContaining(['number', 'slider', 'data-table', 'chart']));
    expect(expected.document.initialState.item).toBe(7);

    const session = createCompilerV2CompileSession();
    try {
      expect(session.compileShared(source)).toStrictEqual(expected);
      // Changing the global's kind must invalidate inference even when the
      // generated component and its exact expression are unchanged.
      const edited = source.replace('<number bind="tariff" label="Tariff" initial="3">',
        '<input bind="tariff" label="Tariff" initial="three">');
      const editedResult = compileLocal(edited);
      expect(editedResult.ok).toBe(false);
      expect(session.compileShared(edited)).toStrictEqual(editedResult);
    } finally {
      session.dispose();
    }
  });

  it('still suggests a global name for an undeclared generated-column dependency', () => {
    const source = generatedFixture().replace('tariff * (len(item) + index)', 'tarif * (len(item) + index)');
    const expected = compileLocal(source);
    expect(expected.ok).toBe(false);
    const unknown = expected.diagnostics.find(item => item.code === 'local.binding.unknown');
    expect(unknown?.message).toContain('Did you mean tariff?');
    expect(unknown?.range.start).toBeGreaterThan(source.indexOf('<column label="Price"'));
    expect(unknown?.range.end).toBeLessThan(source.indexOf('</data-table>'));
    const session = createCompilerV2CompileSession();
    try {
      expect(session.compileShared(source)).toStrictEqual(expected);
    } finally {
      session.dispose();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import { applyLocalState, createLocalStateFile, resolveLocalState } from '../src/local/runtime/state';
import { renderLocalStaticDocument } from '../src/react/server';
import { createLocalConfig, defineLocalComponent } from '../src/sdk';

function codes(source: string): string[] {
  return compileLocal(source).diagnostics.map((item) => item.code);
}

describe('generated data schema', () => {
  it('leaves a host chart with a plain rows prop to its own manifest', () => {
    const chart = defineLocalComponent({
      id: 'example/chart', name: 'chart', version: '1.0.0', protocol: 'reactive-md-component/v1',
      form: 'leaf',
      props: { rows: { kind: 'number', required: true } },
      capabilities: { interactive: false, static: true, ssr: true, offline: true },
    });
    const config = createLocalConfig({ presets: [], components: [chart] });
    expect(compileLocal('<chart rows="3">', { config }).diagnostics).toEqual([]);
  });

  it('preserves shared row keys exactly and rejects or clears unavailable selections', () => {
    const compiled = compileLocal([
      '<external name="labels" type="string-array">',
      '<data-table label="Table" rows="{{ labels }}" key="{{ item }}" bind="picked" initial="ghost">',
      '<column label="Label" value="{{ item }}">',
      '</data-table>',
      '<chart rows="{{ labels }}" key="Label" bind="picked">',
      '<column label="Label" value="{{ item }}">',
      '<column label="Count" value="{{ index + 1 }}">',
      '</chart>',
    ].join('\n'));
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const runtime = createLocalRuntime(compiled.document, { externalValues: { labels: [' A ', 'B'] } });
    try {
      expect(runtime.getParameter('picked')).toBe('');
      expect(runtime.setParameter('picked', 'ghost')).not.toEqual([]);
      expect(runtime.setParameter('picked', ' A ')).toEqual([]);
      const rendered = renderLocalStaticDocument({ document: compiled.document, runtime });
      expect(rendered.ok).toBe(true);
      if (!rendered.ok) return;
      expect(rendered.markup).toContain('<tr class="is-selected"');
      expect(rendered.markup).toContain('class="local-visual-bar is-selected"');
      runtime.setExternalValues({ labels: ['B'] });
      expect(runtime.getParameter('picked')).toBe('');
    } finally {
      runtime.dispose();
    }
  });

  it('accepts multiple bare boolean attributes on one tag', () => {
    const result = compileLocal('<input bind="name" label="Name" required disabled>');
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('accepts typed data-table interactions, selection and column formats', () => {
    const result = compileLocal([
      '<const name="months" value="{{ range(1, 4) }}">',
      '<data-table label="Months" rows="{{ months }}" key="{{ item }}" searchable sortable page-size="2" bind="picked" initial="2">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item * 10 }}" format="currency" currency="USD" digits="0">',
      '<column label="Share" value="{{ item / 4 }}" format="percent" locale="de-DE">',
      '</data-table>',
    ].join('\n'));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    expect(result.document.bindings.picked).toMatchObject({ type: 'string', family: 'selection' });
    expect(result.document.initialState.picked).toBe('2');
  });

  it('accepts generated chart rows with column children', () => {
    const result = compileLocal([
      '<number bind="rate" label="Rate" initial="2">',
      '<chart kind="bar" title="Revenue" rows="{{ range(1, 4) }}" x="Month" y="Revenue">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item * rate }}" format="currency" currency="EUR">',
      '</chart>',
    ].join('\n'));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('validates generated chart column references', () => {
    expect(codes([
      '<chart rows="{{ range(1, 3) }}" x="Missing" y="Revenue">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n'))).toContain('local.chart.column');

    expect(codes([
      '<chart rows="{{ range(1, 3) }}" key="Mont" bind="picked">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n'))).toContain('local.selection.key');

    expect(codes([
      '<chart rows="{{ range(1, 3) }}">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Month" value="{{ item * 2 }}">',
      '</chart>',
    ].join('\n'))).toContain('local.table.header.duplicate');

    expect(codes([
      '<chart rows="{{ range(1, 3) }}">',
      '<column label="Month, week" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n'))).toContain('local.chart.column');

    const invalidMax = compileLocal([
      '<chart rows="{{ range(1, 3) }}" max-rows="5000">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n'));
    expect(invalidMax.diagnostics.map((item) => item.code)).not.toContain('local.budget.data-table.rows');
  });

  it.each([
    ['kind="bar" x="Category" y="Value"', 'Value', "'text'"],
    ['kind="bar" x="Value"', 'Category', 'index + 1'],
    ['kind="scatter" y="Value"', 'Category', 'index + 1'],
    ['kind="pie"', 'Value', "'text'"],
  ])('requires numbers in the numeric columns of a generated chart with %s', (attrs, label, value) => {
    const categoryColumn = '<column label="Category" value="{{ item }}">';
    const valueColumn = `<column label="Value" value="{{ ${value} }}">`;
    const source = [`<chart rows="{{ ['A', 'B'] }}" ${attrs}>`, categoryColumn, valueColumn, '</chart>'].join('\n');
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find(item => item.code === 'local.chart.numeric');
    expect(diagnostic?.message).toContain(`"${label}"`);
    expect(diagnostic && source.slice(diagnostic.range.start, diagnostic.range.end))
      .toBe(label === 'Category' ? categoryColumn : valueColumn);
  });

  it('allows null gaps alongside numbers in generated chart series', () => {
    const result = compileLocal([
      '<external name="labels" type="string-array">',
      '<chart rows="{{ labels }}">',
      '<column label="Label" value="{{ item }}">',
      '<column label="Missing series" value="{{ null }}">',
      '<column label="Partial series" value="{{ index == 0 ? null : index }}">',
      '</chart>',
    ].join('\n'));
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('validates static currency and locale column attributes', () => {
    expect(codes([
      '<chart rows="{{ range(1, 3) }}">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}" format="currency" currency="eur">',
      '</chart>',
    ].join('\n'))).toContain('local.attribute.type');

    expect(codes([
      '<chart rows="{{ range(1, 3) }}">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}" format="number" locale="xx-XX">',
      '</chart>',
    ].join('\n'))).toContain('local.attribute.type');

    expect(codes([
      '<chart rows="{{ range(1, 3) }}">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}" format="currency" currency="EUR" locale="de-DE">',
      '</chart>',
    ].join('\n'))).toEqual([]);
  });

  it('shares document generated row budgets with generated charts', () => {
    const charts = Array.from({ length: 3 }, (_value, index) => [
      `<chart rows="{{ range(1, 4) }}" max-rows="1000" title="Chart ${index}">`,
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item * 2 }}">',
      '</chart>',
    ].join('\n')).join('\n\n');
    expect(codes(charts)).toContain('local.budget.data-table.rows');
  });

  it('rejects mixed generated-chart bodies and non-array row sources', () => {
    expect(codes([
      '<chart rows="{{ range(1, 3) }}">',
      '| Month | Revenue |',
      '| --- | --- |',
      '| 1 | 2 |',
      '</chart>',
    ].join('\n'))).toContain('local.structure.children');

    expect(codes([
      '<chart rows="{{ 3 }}">',
      '<column label="Month" value="{{ item }}">',
      '</chart>',
    ].join('\n'))).toContain('local.data-table.rows');
  });
});

describe('dynamic option schema', () => {
  it('rejects cycles through named computations and other selectors', () => {
    expect(codes([
      '<computed name="available" value="{{ second == \'a\' ? [\'b\'] : [\'a\'] }}">',
      '<select bind="first" label="First" options="{{ available }}"></select>',
      '<select bind="second" label="Second" options="{{ [first] }}"></select>',
    ].join('\n'))).toContain('local.dynamic-options');
    expect(codes('<select bind="cycle" label="Cycle" options="{{ [cycle] }}"></select>'))
      .toContain('local.dynamic-options');
  });

  it('reconciles available options atomically and preserves an initial while data is missing', () => {
    const result = compileLocal([
      '<external name="subjects" type="string-array">',
      '<select bind="subject" label="Subject" initial="Physics" options="{{ subjects }}"></select>',
      '<select bind="nextSubject" label="Next" options="{{ [subject] }}"></select>',
    ].join('\n'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const runtime = createLocalRuntime(result.document);
    try {
      expect(runtime.getParameter('subject')).toBe('Physics');
      expect(runtime.setExternalValues({ subjects: ['Math', 'Physics'] })).toEqual([]);
      expect(runtime.getParameters()).toEqual({ subject: 'Physics', nextSubject: 'Physics' });
      const states: unknown[] = [];
      runtime.subscribe(() => states.push(runtime.getParameters()));
      expect(runtime.setParameter('subject', 'Other')).not.toEqual([]);
      expect(runtime.setExternalValues({ subjects: ['Math'] })).toEqual([]);
      expect(states).toEqual([{ subject: 'Math', nextSubject: 'Math' }]);
    } finally {
      runtime.dispose();
    }
  });

  it('validates a saved dynamic choice with the host values during restore', () => {
    const compiled = compileLocal([
      '<external name="subjects" type="string-array">',
      '<select bind="subject" label="Subject" options="{{ subjects }}"></select>',
    ].join('\n'));
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const externalValues = { subjects: ['Math', 'Physics'] };
    const runtime = createLocalRuntime(compiled.document, { externalValues });
    try {
      const file = createLocalStateFile(compiled.document, { subject: 'Physics' });
      expect(resolveLocalState(compiled.document, file, { externalValues }).ok).toBe(true);
      expect(applyLocalState(runtime, file)).toEqual([]);
      expect(runtime.getParameter('subject')).toBe('Physics');
      const invalid = createLocalStateFile(compiled.document, { subject: 'Unavailable' });
      expect(applyLocalState(runtime, invalid)).not.toEqual([]);
      expect(runtime.getParameter('subject')).toBe('Physics');
    } finally {
      runtime.dispose();
    }
  });

  it('accepts external and computed string arrays without option children', () => {
    const result = compileLocal([
      '<external name="subjects" type="string-array">',
      '<const name="plans" value="{{ [\'basic\', \'pro\'] }}">',
      '<select bind="subject" label="Subject" options="{{ subjects }}"></select>',
      '<radio-group bind="plan" label="Plan" options="{{ plans }}"></radio-group>',
      '<multi-select bind="picked" label="Picked" options="{{ subjects }}" max-selected="2"></multi-select>',
    ].join('\n'));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    expect(result.document.bindings.subject).toMatchObject({ type: 'string', family: 'choice' });
    expect(result.document.initialState.subject).toBe('');
    expect(result.document.bindings.picked).toMatchObject({ type: 'array', family: 'multi-select', maxItems: 2 });
  });

  it('accepts a dynamic multi-select initial list without static options', () => {
    const result = compileLocal([
      '<external name="subjects" type="string-array">',
      '<multi-select bind="picked" label="Picked" initial="math, physics" options="{{ subjects }}">',
      '</multi-select>',
    ].join('\n'));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    expect(result.document.initialState.picked).toEqual(['math', 'physics']);
    expect(result.document.bindings.picked.maxItems).toBeUndefined();
  });

  it('rejects both option children and an options expression', () => {
    expect(codes([
      '<select bind="plan" label="Plan" options="{{ [\'a\'] }}">',
      '<option value="a">A</option>',
      '</select>',
    ].join('\n'))).toContain('local.dynamic-options');
  });

  it('requires a string array and a full interpolation', () => {
    expect(codes('<select bind="plan" label="Plan" options="{{ [1, 2] }}"></select>'))
      .toContain('local.dynamic-options');
    expect(codes('<select bind="plan" label="Plan" options="a,b"></select>'))
      .toContain('local.attribute.interpolation');
  });

  it('accepts statically empty dynamic option lists', () => {
    const direct = compileLocal('<select bind="plan" label="Plan" options="{{ [] }}"></select>');
    expect(direct.ok, JSON.stringify(direct.diagnostics)).toBe(true);

    const viaConst = compileLocal([
      '<const name="none" value="{{ [ ] }}">',
      '<const name="alias" value="{{ none }}">',
      '<select bind="plan" label="Plan" options="{{ alias }}"></select>',
    ].join('\n'));
    expect(viaConst.ok, JSON.stringify(viaConst.diagnostics)).toBe(true);
  });

  it('requires identical dynamic option expressions on a shared binding', () => {
    expect(codes([
      '<const name="a" value="{{ [\'x\'] }}">',
      '<const name="b" value="{{ [\'x\'] }}">',
      '<select bind="choice" label="One" options="{{ a }}"></select>',
      '<choices bind="choice" label="Two" options="{{ b }}"></choices>',
    ].join('\n'))).toContain('local.binding.option');

    const same = compileLocal([
      '<const name="a" value="{{ [\'x\'] }}">',
      '<select bind="choice" label="One" options="{{ a }}"></select>',
      '<choices bind="choice" label="Two" options="{{a}}"></choices>',
    ].join('\n'));
    expect(same.ok, JSON.stringify(same.diagnostics)).toBe(true);
  });
});

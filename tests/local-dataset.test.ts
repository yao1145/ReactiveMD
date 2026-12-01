import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import { renderLocalStaticDocument } from '../src/react/server';

const dataset = [
  '<dataset name="stations" key="id">',
  '| id | 工位 | 负责人 |',
  '| --- | --- | --- |',
  '| electronics | 小家电 | Iris |',
  '| bikes | **自行车** | Sam |',
  '</dataset>',
].join('\n');

describe('Markdown datasets', () => {
  it('resolves forward references from constants, generated columns and rendered prose', () => {
    const source = [
      '<const name="lead" value="{{ lookup(stations, \'bikes\', \'负责人\') }}">',
      '<input bind="stations" label="Station" initial="bikes">',
      '',
      '工位：{{ lookup(stations, stations, \'工位\') }}。负责人：{{ lead }}。',
      '',
      '<data-table label="负责人" rows="{{ [stations] }}" key="{{ item }}">',
      '<column label="姓名" value="{{ lookup(stations, item, \'负责人\') }}">',
      '</data-table>',
      '',
      dataset,
    ].join('\n');
    const result = compileLocal(source);
    expect(result.diagnostics).toEqual([]);
    if (!result.ok) throw new Error('Failed to compile dataset');
    const document = structuredClone(result.document);
    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.snapshot().state.lead).toBe('Sam');
      expect(runtime.snapshot().state).not.toHaveProperty('@dataset:stations');
      expect(runtime.evaluate("lookup(stations, stations, '工位')")).toBe('自行车');
      runtime.setParameter('stations', 'electronics');
      expect(runtime.evaluate("lookup(stations, stations, '负责人')")).toBe('Iris');
      expect(runtime.evaluate("lookup(stations, 'unknown', '工位')")).toBeNull();
      expect(runtime.evaluate("lookup(stations, 'bikes', 'unknown')")).toBeNull();
      runtime.setParameter('stations', 'bikes');
      const rendered = renderLocalStaticDocument({ document, runtime });
      expect(rendered.ok).toBe(true);
      if (!rendered.ok) throw new Error(JSON.stringify(rendered.diagnostics));
      expect(rendered.markup).toContain('自行车');
      expect(rendered.markup).toContain('Sam');
      expect(rendered.markup).toContain('<td data-align="center">Sam</td>');
      expect(rendered.markup).not.toContain('Iris');
    } finally {
      runtime.dispose();
    }
  });

  it.each([
    [dataset.replace('key="id"', 'key="missing"'), 'local.dataset.key'],
    [dataset.replace('| bikes |', '| electronics |'), 'local.dataset.row-key'],
    [dataset.replace('Sam', '{{ 5 }}'), 'local.dataset.cell'],
    [dataset + '\n\n' + dataset, 'local.dataset.duplicate'],
    ['<panel>\n' + dataset + '\n</panel>', 'local.dataset.placement'],
    ["{{ lookup(missing, 'bikes', '工位') }}", 'local.dataset.unknown'],
  ])('reports invalid dataset syntax with %s', (source, code) => {
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code }));
  });

  it('locates an unknown dataset reference in the authored generated column', () => {
    const source = [
      '<data-table label="Stations" rows="{{ [\'bikes\'] }}" key="{{ item }}">',
      '<column label="Lead" value = "{{ &quot;missing&quot; + lookup(missing, item, \'负责人\') }}">',
      '</data-table>',
    ].join('\n');
    const start = source.indexOf('lookup(missing') + 'lookup('.length;
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: 'local.dataset.unknown',
      range: { start, end: start + 'missing'.length },
    })]);
  });

  it.each(['const', 'computed'])('locates a dataset dependency inside the authored <%s> value', tag => {
    const source = `<${tag} name="lead" value="{{ &quot;other&quot; + lookup(missing, 'bikes', 'Lead') }}">`;
    const start = source.indexOf('lookup(missing') + 'lookup('.length;
    const result = compileLocal(source);
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: 'local.dataset.unknown',
      range: { start, end: start + 'missing'.length },
    })]);
  });

  it('locates each unknown dataset reference in a template attribute with multiple interpolations', () => {
    const source = '<number label="&quot; {{ 1 }} {{ &quot;other&quot; + lookup(missing, \'bikes\', \'Lead\') }} ' +
      '{{ &quot;other&quot; + lookup(missing, \'bikes\', \'Lead\') }}">';
    const starts = [...source.matchAll(/lookup\(missing/g)].map(match => match.index + 'lookup('.length);
    const result = compileLocal(source);
    expect(result.diagnostics).toEqual(starts.map(start => expect.objectContaining({
      code: 'local.dataset.unknown',
      range: { start, end: start + 'missing'.length },
    })));
  });

});

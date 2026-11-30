import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import type { Diagnostic, LocalDocument, LocalNode, LocalValue } from '../src/local/types';
import { LocalDocumentView } from '../src/react/rendering/document/LocalDocumentView';
import {
  createLocalComponentContext,
  type LocalComponentAdapterEnvironment,
  type LocalComponentContext,
} from '../src/react/component-api';
import { DEFAULT_SEMANTIC_COMPONENTS } from '../src/presets/default-semantics';
import { inlinePlainText } from '../src/react/component-utils';
import { SelectView } from '../src/components/controls/controls';
import { normalizeDynamicSelection } from '../src/local/evaluation/choice-values';
import { createLocalConfig, defineLocalComponent } from '../src/sdk';

interface Mounted {
  document: LocalDocument;
  runtime: ReturnType<typeof createLocalRuntime>;
}

function mount(source: string, externalValues?: Record<string, LocalValue>): Mounted {
  const result = compileLocal(source);
  if (!result.ok) {
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join('\n'));
  }
  return {
    document: result.document,
    runtime: createLocalRuntime(result.document, externalValues ? { externalValues } : undefined),
  };
}

function render(
  mounted: Mounted,
  mode: 'interactive' | 'static' = 'interactive',
  diagnostics?: Diagnostic[],
): string {
  return renderToStaticMarkup(
    <LocalDocumentView
      document={mounted.document}
      runtime={mounted.runtime}
      mode={mode}
      onDiagnostics={(items) => diagnostics?.push(...items)}
    />,
  );
}

function nodesNamed(document: LocalDocument, name: string): LocalNode[] {
  const found: LocalNode[] = [];
  const visit = (nodes: LocalNode[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.type === 'component' && node.name === name) found.push(node);
      visit(node.children);
    }
  };
  visit(document.nodes);
  return found;
}

function componentContext(
  runtime: Mounted['runtime'],
  node: LocalNode,
  renderInline: LocalComponentAdapterEnvironment['renderInline'] = () => null,
  definitions: readonly typeof DEFAULT_SEMANTIC_COMPONENTS[number][] = DEFAULT_SEMANTIC_COMPONENTS,
): LocalComponentContext {
  return createLocalComponentContext(node, {
    runtime,
    mode: 'interactive',
    locale: 'en',
    visible: true,
    disabled: false,
    disabledInvalid: false,
    resetToken: 0,
    definitionFor: (name) => definitions.find((item) => item.name === name),
    validationFieldFor: () => ({ invalid: false }),
    validationHintFor: () => null,
    sourceAttributes: () => ({}),
    renderChildren: () => null,
    renderInline,
    renderToText: () => '',
    report: () => {},
    targetId: () => undefined,
    anchorId: () => undefined,
    jumpAllowed: () => false,
    jumpTo: () => 'missing',
  });
}

const DYNAMIC_SOURCE = [
  '<external name="subjects" type="string-array">',
  '<select bind="subject" label="Subject" options="{{ subjects }}"></select>',
  '<multi-select bind="picked" label="Picked" options="{{ subjects }}" max-selected="2"></multi-select>',
].join('\n');

describe('dynamic option rendering', () => {
  it('renders select and multi-select labels from an external string array', () => {
    const mounted = mount(DYNAMIC_SOURCE, {
      subjects: ['Math', 'Physics', 'Chemistry'],
    });
    try {
      const diagnostics: Diagnostic[] = [];
      const html = render(mounted, 'interactive', diagnostics);
      expect(html).toContain('Subject');
      expect(html).toContain('Picked');
      // The select trigger shows the first option at SSR; multi-select lists all.
      expect(html).toContain('Math');
      expect(html).toContain('Physics');
      expect(html).toContain('Chemistry');
      expect(html).not.toContain('local-empty-options');
      expect(html).not.toContain('Missing options');
      // The string[] source must not produce a scalar prop failure.
      expect(diagnostics.filter((item) => item.code === 'local.component.prop')).toEqual([]);
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('maps stored values to labels in static rendering', () => {
    const mounted = mount(DYNAMIC_SOURCE, {
      subjects: ['Math', 'Physics', 'Chemistry'],
    });
    try {
      const select = nodesNamed(mounted.document, 'select')[0]!;
      const multi = nodesNamed(mounted.document, 'multi-select')[0]!;
      expect(mounted.runtime.set(select, 'Physics')).toEqual([]);
      expect(mounted.runtime.set(multi, ['Chemistry', 'Math'])).toEqual([]);

      const html = render(mounted, 'static');
      expect(html).toContain('Physics');
      // Multi-select labels follow option source order, not stored order.
      expect(html).toContain('Math, Chemistry');
      expect(html).not.toContain('Missing options');
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('renders static snapshots from the stored value without writing state', () => {
    const mounted = mount(DYNAMIC_SOURCE, { subjects: ['Math', 'Physics'] });
    try {
      const select = nodesNamed(mounted.document, 'select')[0]!;
      const before = mounted.runtime.snapshot();
      const html = render(mounted, 'static');
      expect(html).toContain('Math');
      expect(html).toContain('—');
      expect(html).toContain('Subject');
      expect(mounted.runtime.get(select)).toBe('Math');
      expect(mounted.runtime.snapshot()).toBe(before);
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('projects dynamic options as stable option content', () => {
    const mounted = mount(DYNAMIC_SOURCE, {
      subjects: ['Math', 'Physics', 'Math', '', 'Chemistry'],
    });
    try {
      const node = nodesNamed(mounted.document, 'select')[0]!;
      const context = componentContext(
        mounted.runtime,
        node,
        (nodes) => (nodes ?? []).map((child) => child.value ?? ''),
      );

      expect(context.props.options).toEqual(['Math', 'Physics', 'Chemistry']);
      const options = context.children.options();
      expect(options.map((option) => option.value)).toEqual(['Math', 'Physics', 'Chemistry']);
      expect(options.map((option) => option.label)).toEqual(['Math', 'Physics', 'Chemistry']);
      expect(options.map((option) => option.content.id)).toEqual([
        `${node.id}:option:0`,
        `${node.id}:option:1`,
        `${node.id}:option:2`,
      ]);
      for (const option of options) {
        expect(inlinePlainText(context, option.content.children)).toBe(option.value);
      }
      expect(renderToStaticMarkup(<>{options.map((option) => option.render())}</>))
        .toBe('MathPhysicsChemistry');
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('renders computed string arrays and deduplicates repeated values', () => {
    const mounted = mount([
      '<computed name="doubled" value="{{ [\'A\', \'B\', \'A\'] }}">',
      '<const name="sized" value="{{ [\'C\', \'D\'] }}">',
      '<choices bind="letter" label="Letter" options="{{ doubled }}"></choices>',
      '<radio-group bind="rank" label="Rank" options="{{ sized }}"></radio-group>',
    ].join('\n'));
    try {
      const html = render(mounted);
      expect(html).toContain('Letter');
      expect(html).toContain('Rank');
      expect(html).toMatch(/<span>A<\/span>/);
      expect(html.match(/<span>A<\/span>/g)).toHaveLength(1);
      expect(html).toContain('<span>B</span>');
      expect(html).toContain('<span>C</span>');
      expect(html).toContain('<span>D</span>');
    } finally {
      mounted.runtime.dispose();
    }
  });
});

describe('dynamic option empty state', () => {
  it('shows a disabled empty state instead of the missing-options error', () => {
    const mounted = mount(DYNAMIC_SOURCE, { subjects: [] });
    try {
      const interactive = render(mounted);
      expect(interactive).toContain('No options');
      expect(interactive).not.toContain('Missing options');
      expect(interactive).not.toContain('local-error');
      expect(interactive.match(/aria-disabled="true"/g)).toHaveLength(2);
      expect(interactive.match(/data-rmd-empty-options=""/g)).toHaveLength(2);

      const staticHtml = render(mounted, 'static');
      expect(staticHtml).toContain('No options');
      expect(staticHtml).not.toContain('Missing options');
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('shows the empty state for choices and radio groups', () => {
    const mounted = mount([
      '<external name="subjects" type="string-array">',
      '<choices bind="letter" label="Letter" options="{{ subjects }}"></choices>',
      '<radio-group bind="rank" label="Rank" options="{{ subjects }}"></radio-group>',
    ].join('\n'), { subjects: [] });
    try {
      const html = render(mounted);
      expect(html.match(/data-rmd-empty-options=""/g)).toHaveLength(2);
      expect(html).toContain('No options');
      expect(html).not.toContain('Missing options');
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('localizes the empty state', () => {
    const mounted = mount(DYNAMIC_SOURCE, { subjects: [] });
    try {
      const html = renderToStaticMarkup(
        <LocalDocumentView document={mounted.document} runtime={mounted.runtime} locale="zh" />,
      );
      expect(html).toContain('没有选项');
      expect(html).not.toContain('缺少选项');
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('normalizes single and multi selections for empty option sources', () => {
    expect(normalizeDynamicSelection([], 'stale', false)).toBe('');
    expect(normalizeDynamicSelection([], '', false)).toBeNull();
    expect(normalizeDynamicSelection([], null, false)).toBeNull();
    expect(normalizeDynamicSelection([], ['a'], true)).toEqual([]);
    expect(normalizeDynamicSelection([], [], true)).toBeNull();
  });
});

describe('dynamic option selection normalization', () => {
  it('keeps a valid single selection and falls back to the first option', () => {
    expect(normalizeDynamicSelection(['a', 'b'], 'b', false)).toBeNull();
    expect(normalizeDynamicSelection(['a', 'b'], 'stale', false)).toBe('a');
    expect(normalizeDynamicSelection(['a', 'b'], '', false)).toBe('a');
    expect(normalizeDynamicSelection(['', 'a'], 'a', false)).toBeNull();
  });

  it('filters, deduplicates and orders multi selections by option source', () => {
    expect(normalizeDynamicSelection(['a', 'b', 'c'], ['c', 'z', 'a', 'c'], true))
      .toEqual(['a', 'c']);
    expect(normalizeDynamicSelection(['a', 'b', 'c'], ['a', 'c'], true)).toBeNull();
    expect(normalizeDynamicSelection(['a', 'b', 'c'], ['a', 'b', 'c'], true, 2))
      .toEqual(['a', 'b']);
    expect(normalizeDynamicSelection(['a', 'b'], ['b'], true, 0)).toEqual([]);
    expect(normalizeDynamicSelection(['a', 'b'], ['b'], true)).toBeNull();
  });

  it('accepts normalized values through the runtime binding', () => {
    const mounted = mount(DYNAMIC_SOURCE, {
      subjects: ['Math', 'Physics', 'Chemistry'],
    });
    try {
      const select = nodesNamed(mounted.document, 'select')[0]!;
      const multi = nodesNamed(mounted.document, 'multi-select')[0]!;
      const options = ['Math', 'Physics', 'Chemistry'];

      const selectNext = normalizeDynamicSelection(options, mounted.runtime.get(select), false);
      expect(selectNext).toBeNull();
      expect(mounted.runtime.set(select, 'Math')).toEqual([]);
      expect(mounted.runtime.get(select)).toBe('Math');

      const multiNext = normalizeDynamicSelection(options, ['Chemistry', 'missing'], true, 2);
      expect(multiNext).toEqual(['Chemistry']);
      expect(mounted.runtime.set(multi, multiNext as string[])).toEqual([]);
      expect(mounted.runtime.get(multi)).toEqual(['Chemistry']);
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('deduplicates option sources while preserving the first occurrence', () => {
    expect(normalizeDynamicSelection(['a', 'a', 'b'], ['b', 'a'], true)).toEqual(['a', 'b']);
    expect(normalizeDynamicSelection(['a', 'a', 'b'], ['a', 'b'], true)).toBeNull();
    expect(normalizeDynamicSelection(['a', 'a'], 'a', false)).toBeNull();
  });
});

describe('dynamic option compile contract', () => {
  it('preserves a host options prop and its authored option children', () => {
    const base = DEFAULT_SEMANTIC_COMPONENTS.find(item => item.name === 'select')!;
    const option = DEFAULT_SEMANTIC_COMPONENTS.find(item => item.name === 'option')!;
    const definition = defineLocalComponent({
      ...base, id: 'example/host-select', name: 'host-select',
      props: { ...base.props, options: { kind: 'string', dynamic: true } },
      rules: base.rules?.filter(rule => rule.kind === 'options-body'),
    });
    const definitions = [definition, option];
    const config = createLocalConfig({ presets: [], components: definitions });
    const source = '<host-select label="Host" options="{{ \'Compact\' }}">\n<option value="a">A</option>\n</host-select>';
    const compiled = compileLocal(source, { config });
    expect(compiled.ok, JSON.stringify(compiled.diagnostics)).toBe(true);
    if (!compiled.ok) return;
    const runtime = createLocalRuntime(compiled.document);
    try {
      const context = componentContext(runtime, compiled.document.nodes[0], undefined, definitions);
      expect(context.props.options).toBe('Compact');
      expect(context.children.options().map(item => item.value)).toEqual(['a']);
    } finally {
      runtime.dispose();
    }
  });
  it('accepts identical dynamic expressions on a shared binding', () => {
    const result = compileLocal([
      '<const name="plans" value="{{ [\'basic\', \'pro\'] }}">',
      '<select bind="plan" label="One" options="{{ plans }}"></select>',
      '<choices bind="plan" label="Two" options="{{ plans }}"></choices>',
    ].join('\n'));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  });

  it('reports a binding option diagnostic for mixed sources', () => {
    const different = compileLocal([
      '<const name="a" value="{{ [\'x\'] }}">',
      '<const name="b" value="{{ [\'x\'] }}">',
      '<select bind="choice" label="One" options="{{ a }}"></select>',
      '<choices bind="choice" label="Two" options="{{ b }}"></choices>',
    ].join('\n'));
    expect(different.diagnostics.map((item) => item.code)).toContain('local.binding.option');

    const mixed = compileLocal([
      '<const name="a" value="{{ [\'x\'] }}">',
      '<select bind="choice" label="One" options="{{ a }}"></select>',
      '<choices bind="choice" label="Two"><option value="x">X</option></choices>',
    ].join('\n'));
    expect(mixed.diagnostics.map((item) => item.code)).toContain('local.binding.option');
  });

  it('rejects option children combined with an options expression', () => {
    const result = compileLocal([
      '<select bind="plan" label="Plan" options="{{ [\'a\'] }}">',
      '<option value="a">A</option>',
      '</select>',
    ].join('\n'));
    expect(result.diagnostics.map((item) => item.code)).toContain('local.dynamic-options');
  });
});

describe('static option children', () => {
  it('keeps the authored option path unchanged', () => {
    const mounted = mount([
      '<select bind="color" label="Color">',
      '<option value="red">Red</option>',
      '<option value="blue">Blue</option>',
      '</select>',
      '<multi-select bind="picked" label="Picked">',
      '<option value="a">Alpha</option>',
      '<option value="b">Beta</option>',
      '</multi-select>',
    ].join('\n'));
    try {
      const html = render(mounted);
      expect(html).toContain('Red');
      expect(html).toContain('Alpha');
      expect(html).toContain('Beta');
      expect(html).not.toContain('data-rmd-empty-options');
      expect(html).not.toContain('No options');

      const staticHtml = render(mounted, 'static');
      expect(staticHtml).toContain('Red');
      expect(staticHtml).not.toContain('No options');
    } finally {
      mounted.runtime.dispose();
    }
  });

  it('keeps the missing-options error for static option children', () => {
    // The compiler rejects an empty static select, so the runtime fallback is
    // exercised through the public component context it would receive.
    const mounted = mount('<select label="Base"><option value="a">A</option></select>');
    try {
      const node: LocalNode = {
        id: 'empty-static-select',
        type: 'component',
        name: 'select',
        attrs: { label: 'Empty' },
        children: [],
        range: { start: 0, end: 0 },
      };
      const html = renderToStaticMarkup(createElement(SelectView, componentContext(mounted.runtime, node)));
      expect(html).toContain('Missing options');
      expect(html).not.toContain('No options');
    } finally {
      mounted.runtime.dispose();
    }
  });
});

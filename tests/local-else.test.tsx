import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import type { LocalDocument, LocalNode, LocalRuntime, LocalValue } from '../src/local/types';
import { LocalDocumentView } from '../src/react/rendering/document/LocalDocumentView';
import { renderLocalStaticDocument, renderLocalStaticMarkup } from '../src/react/server';

const PAIR = [
  '<toggle bind="show" label="Show">',
  '',
  '<if when="{{ show }}">',
  'Then branch.',
  '</if>',
  '<else>',
  'Else branch.',
  '</else>',
].join('\n');

function compile(source: string): LocalDocument {
  const result = compileLocal(source);
  if (!result.ok) throw new Error(result.diagnostics.map(item => item.message).join('; '));
  return result.document;
}

function renderWith(document: LocalDocument, runtime: LocalRuntime): string {
  return renderToStaticMarkup(<LocalDocumentView document={document} runtime={runtime} />);
}

function mount(source: string, parameters: Record<string, LocalValue> = {}): { html: string; runtime: LocalRuntime } {
  const document = compile(source);
  const runtime = createLocalRuntime(document);
  for (const [name, value] of Object.entries(parameters)) runtime.setParameter(name, value);
  return { html: renderWith(document, runtime), runtime };
}

function branchTag(html: string, kind: 'if' | 'else'): string {
  const pattern = kind === 'else'
    ? /<div[^>]*class="local-if md-if local-else"[^>]*>/
    : /<div[^>]*class="local-if md-if"[^>]*>/;
  return pattern.exec(html)?.[0] ?? '';
}

function hidden(tag: string): boolean {
  return tag.includes(' hidden=""') && tag.includes('aria-hidden="true"');
}

describe('<else> branches', () => {
  it.each(['', 'panel'])('short-circuits skipped conditions in SSR inside %s', (container) => {
    const branches = [
      '<number bind="mode" label="Mode" initial="0">',
      '<if when="{{ mode == 0 }}">First.</if>',
      '<else when="{{ 1 / mode > 0 }}">Second.</else>',
      '<else>Fallback.</else>',
    ].join('\n');
    const document = compile(container ? `<${container}>\n${branches}\n</${container}>` : branches);
    const runtime = createLocalRuntime(document);
    const evaluate = vi.spyOn(runtime, 'evaluate');
    try {
      expect(renderLocalStaticDocument({ document, runtime })).toMatchObject({ ok: true, diagnostics: [] });
      expect(evaluate.mock.calls.filter(([expression]) => expression === 'mode == 0')).toHaveLength(1);
      expect(evaluate).not.toHaveBeenCalledWith('1 / mode > 0');
    } finally {
      runtime.dispose();
    }
  });

  it('reports a reached condition failure during SSR', () => {
    const document = compile([
      '<if when="{{ false }}">First.</if>',
      '<else when="{{ 1 / 0 > 0 }}">Second.</else>',
      '<else>Fallback.</else>',
    ].join('\n'));
    const runtime = createLocalRuntime(document);
    try {
      expect(renderLocalStaticDocument({ document, runtime })).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({ code: 'local.component.prop' })],
      });
    } finally {
      runtime.dispose();
    }
  });

  it('selects only the first matching branch and stops at a reached condition error', () => {
    const source = [
      '<number bind="mode" label="Mode" initial="0">',
      '<if when="{{ mode == 0 }}">First.</if>',
      '<!-- Between branches -->',
      '<else when="{{ 1 / (mode - 2) > 0 }}">Second.</else>',
      '<else when="{{ mode == 3 }}">Third.</else>',
      '<else>Fallback.</else>',
    ].join('\n');
    const document = compile(source);
    const runtime = createLocalRuntime(document);
    try {
      const visibility = (mode: number) => {
        runtime.setParameter('mode', mode);
        const html = renderWith(document, runtime);
        const branches = [...html.matchAll(/<div[^>]*class="local-if md-if(?: local-else)?"[^>]*>/g)];
        return { html, visible: branches.map(([tag]) => !hidden(tag)) };
      };
      expect(visibility(0).visible).toEqual([true, false, false, false]);
      expect(visibility(3).visible).toEqual([false, true, false, false]);
      expect(visibility(1).visible).toEqual([false, false, false, true]);
      const error = visibility(2);
      expect(error.visible).toEqual([false, false, false, false]);
      expect(error.html).toContain('Cannot compute');
    } finally {
      runtime.dispose();
    }
  });
  it('compiles a direct if/else pair and keeps hidden branch bindings initialized', () => {
    const source = [
      '<toggle bind="show" label="Show">',
      '',
      '<if when="{{ show }}">',
      'Then branch.',
      '</if>',
      '<else>',
      '<number bind="n" label="Hidden count" initial="4">',
      '</else>',
      '',
      'Hidden count: {{ n }}',
    ].join('\n');
    const result = compileLocal(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    if (!result.ok) return;
    expect(result.document.initialState).toMatchObject({ show: false, n: 4 });
    const runtime = createLocalRuntime(result.document);
    try {
      const html = renderWith(result.document, runtime);
      expect(html).toContain('Hidden count:');
      expect(html).toContain('4');
    } finally {
      runtime.dispose();
    }
  });

  it('shows the alternative branch when the condition is false and flips when it becomes true', () => {
    const { html, runtime } = mount(PAIR);
    try {
      expect(html).toContain('Then branch.');
      expect(html).toContain('Else branch.');
      expect(hidden(branchTag(html, 'if'))).toBe(true);
      expect(hidden(branchTag(html, 'else'))).toBe(false);

      runtime.setParameter('show', true);
      const next = renderWith(runtime.document, runtime);
      expect(hidden(branchTag(next, 'if'))).toBe(false);
      expect(hidden(branchTag(next, 'else'))).toBe(true);
      expect(next).toContain('Then branch.');
      expect(next).toContain('Else branch.');
    } finally {
      runtime.dispose();
    }
  });

  it('nests if/else pairs without leaking the outer branch selection', () => {
    const source = [
      '<toggle bind="a" label="A">',
      '<toggle bind="b" label="B">',
      '',
      '<if when="{{ a }}">',
      'A branch.',
      '</if>',
      '<else>',
      '<if when="{{ b }}">',
      'B branch.',
      '</if>',
      '<else>',
      'C branch.',
      '</else>',
      '</else>',
    ].join('\n');
    const { html, runtime } = mount(source);
    const tags = (value: string) => [...value.matchAll(/<div[^>]*class="local-if md-if(?: local-else)?"[^>]*>/g)].map(match => match[0]);
    try {
      expect(tags(html).map(hidden)).toEqual([true, false, true, false]);
      runtime.setParameter('b', true);
      const next = renderWith(runtime.document, runtime);
      expect(tags(next).map(hidden)).toEqual([true, false, false, true]);
      expect(next).toContain('B branch.');
      expect(next).toContain('C branch.');
    } finally {
      runtime.dispose();
    }
  });

  it('hides an orphan else whose inner if was replaced by a fallback node', () => {
    // Regression: the outer pair wraps both branches in one context. When the
    // inner `<if>` is replaced (embedding fallback) but its `<else>` survives,
    // that inner else must not consume the outer pair's selection.
    const source = [
      '<toggle bind="show" label="Show">',
      '',
      '<if when="{{ show }}">',
      'Outer then.',
      '</if>',
      '<else>',
      'Outer else.',
      '<if when="{{ show }}">',
      'Inner then.',
      '</if>',
      '<else>',
      'Inner else.',
      '</else>',
      '</else>',
    ].join('\n');
    const document = compile(source);
    const runtime = createLocalRuntime(document);
    const elseTags = (value: string) => [...value.matchAll(/<div[^>]*class="local-if md-if local-else"[^>]*>/g)].map(match => match[0]);
    try {
      const before = renderWith(document, runtime);
      // The intact nested pair shows the inner else while the outer one is shown.
      expect(elseTags(before).map(hidden)).toEqual([false, false]);

      const replaceInnerIf = (nodes: LocalNode[]): LocalNode[] => nodes.map(node => {
        if (node.type !== 'component' || node.name !== 'else') return node;
        return {
          ...node,
          children: (node.children ?? []).map(child =>
            child.type === 'component' && child.name === 'if'
              ? { ...child, type: 'fallback', value: '<if when="{{ show }}">' }
              : child),
        };
      });
      const mutated: LocalDocument = { ...document, nodes: replaceInnerIf(document.nodes) };
      const mutatedRuntime = createLocalRuntime(mutated);
      try {
        mutatedRuntime.setParameter('show', false);
        let html = '';
        expect(() => {
          html = renderWith(mutated, mutatedRuntime);
        }).not.toThrow();

        const tags = elseTags(html);
        expect(tags).toHaveLength(2);
        expect(hidden(tags[0])).toBe(false);
        expect(hidden(tags[1])).toBe(true);
        expect(html).toContain('Outer else.');
        expect(html).not.toContain('Inner then.');
        // The replaced source stays visible as inert fallback text.
        expect(html).toContain('local-fallback');
      } finally {
        mutatedRuntime.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });

  it('hides both branches when the condition cannot be evaluated', () => {
    const { html, runtime } = mount([
      '<number bind="n" label="Divisor" initial="0">',
      '',
      '<if when="{{ 1 / n > 1 }}">',
      'Then branch.',
      '</if>',
      '<else>',
      'Else branch.',
      '</else>',
    ].join('\n'));
    try {
      expect(html).toContain('Cannot compute');
      expect(hidden(branchTag(html, 'if'))).toBe(true);
      expect(hidden(branchTag(html, 'else'))).toBe(true);
    } finally {
      runtime.dispose();
    }
  });

  it('renders a literal if/else pair without a runtime', () => {
    // Literal `when` values are accepted by the static embedding profile, which
    // is also the only profile that can render a conditional without a runtime.
    const options = { embedding: { expressions: 'literal' as const, allowInteractive: false, onUnsupported: 'fallback' as const } };
    const shown = compileLocal('<if when="true">\nShown.\n</if>\n<else>\nHidden.\n</else>', options);
    expect(shown.ok, JSON.stringify(shown.diagnostics)).toBe(true);
    if (!shown.ok) return;
    expect(shown.document.requiresRuntime).toBe(false);
    const first = renderLocalStaticMarkup({ document: shown.document });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.markup).toContain('Shown.');
    expect(first.markup).not.toContain('Hidden.');

    const fallback = compileLocal('<if when="false">\nHidden.\n</if>\n<else>\nShown.\n</else>', options);
    expect(fallback.ok, JSON.stringify(fallback.diagnostics)).toBe(true);
    if (!fallback.ok) return;
    expect(fallback.document.requiresRuntime).toBe(false);
    const second = renderLocalStaticMarkup({ document: fallback.document });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.markup).toContain('Shown.');
    expect(second.markup).not.toContain('Hidden.');
  });

  it('falls back an if/else pair together in a restricted embedding profile', () => {
    const result = compileLocal('<if when="{{ true }}">\nThen.\n</if>\n<else>\nElse.\n</else>', {
      embedding: { expressions: 'literal', allowInteractive: false, onUnsupported: 'fallback' },
    });
    expect(result.ok).toBe(true);
    expect(result.diagnostics.map(item => item.code)).toContain('local.embedding.interactive');
    expect(result.diagnostics.some(item => item.code === 'local.else')).toBe(false);
  });

  it('reports an else without a directly preceding if', () => {
    const orphan = compileLocal('<else>\nOrphan.\n</else>');
    expect(orphan.ok).toBe(false);
    expect(orphan.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'local.else', messageKey: 'local.else.without-if' }),
    ]));

    const separated = compileLocal([
      '<toggle bind="show" label="Show">',
      '',
      '<if when="{{ show }}">Then.</if>',
      '',
      'Interruption.',
      '',
      '<else>Else.</else>',
    ].join('\n'));
    expect(separated.ok).toBe(false);
    expect(separated.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'local.else', messageKey: 'local.else.without-if' }),
    ]));
  });

  it('reports a second else after the same if', () => {
    const result = compileLocal([
      '<toggle bind="show" label="Show">',
      '',
      '<if when="{{ show }}">Then.</if>',
      '<else>Else.</else>',
      '<else>Again.</else>',
    ].join('\n'));
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'local.else', messageKey: 'local.else.duplicate' }),
    ]));
  });
});

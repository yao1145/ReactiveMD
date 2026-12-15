import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { compileLocal } from '../src/local/compilation/compiler';
import { hasRangeShift, sameRangeIdentity } from '../src/local/compilation/range-identity';
import { createHeadingAnchors } from '../src/local/parsing/heading-anchors';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import type { LocalCompileResult, LocalNode } from '../src/local/types';
import { applyLocalResultPatch, applySharedLocalResultPatch, encodeLocalResultPatch } from '../src/compiler/transport/compile-patch';
import { createHeadingLookup } from '../src/react/rendering/document/heading-lookup';
import { projectAnchors, sameAnchorProjection } from '../src/react/rendering/document/view-revision';
import { LocalDocumentView } from '../src/react/rendering/document/LocalDocumentView';
import { createRangeReuse } from '../src/react/rendering/document/range-reuse';
import { defaultReactPreset } from '../src/components/default-preset';
import type { LocalReactConfig } from '../src/react/sdk-core';

type Result = Extract<LocalCompileResult, { ok: true }>;

function compile(source: string): Result {
  const result = compileLocal(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

function replay(first: Result, changed: Result) {
  const patch = encodeLocalResultPatch(first, changed)!;
  const wire = structuredClone(patch);
  const result = applySharedLocalResultPatch(first, wire);
  if (!result?.ok) throw new Error('expected a shared compile result');
  expect(result).toStrictEqual(changed);
  expect(wire).toStrictEqual(patch);
  return result;
}

const fixtures = [
  '## Twin', '## Twin',
  '<slider bind="count" label="Count" initial="2" min="0" max="9">',
  'Result {{ count * 2 }}.', '## Value {{ count }}',
].join('\n\n');
const original = 'Opening sentence.\n\n' + fixtures;
const edited = 'Opening sentence with \u{1f680} and\na second line.\n\n' + fixtures;

function markup(result: Result): string {
  const runtime = createLocalRuntime(result.document);
  try {
    return renderToStaticMarkup(<LocalDocumentView document={result.document} runtime={runtime} onSourceNavigate={() => {}} />);
  } finally {
    runtime.dispose();
  }
}

describe('translation-only worker subtrees', () => {
  it('preserves the full IR, absolute UTF-16 locations and independent SSR markup', () => {
    for (const eol of ['\n', '\r\n']) {
      const initial = compile(original.replaceAll('\n', eol));
      const changed = compile(edited.replaceAll('\n', eol));
      const first = structuredClone(initial);
      const next = replay(initial, changed);
      expect(initial).toStrictEqual(first);
      expect(hasRangeShift(next.document)).toBe(true);
      const [before, after] = [initial, next].map(result => result.document.nodes[1]);
      expect(after).not.toBe(before);
      expect(sameRangeIdentity(before, after)).toBe(true);
      expect(sameRangeIdentity(before.children![0], after.children![0])).toBe(true);
      expect(next.document.source.slice(after.range.start, after.range.end)).toContain('Twin');
      expect(sameRangeIdentity(initial.document.nodes[0], next.document.nodes[0])).toBe(false);
      expect(markup(next)).toBe(markup(changed));
      expect(markup(next)).toContain('data-rmd-source-start="' + after.range.start + '"');
      expect(sameRangeIdentity(before, replay(next, first).document.nodes[1])).toBe(true);
      const ordinary = applyLocalResultPatch(initial, encodeLocalResultPatch(initial, changed)!);
      expect(ordinary).toStrictEqual(changed);
      expect(ordinary?.ok && sameRangeIdentity(before, ordinary.document.nodes[1])).toBe(false);
      expect(hasRangeShift(structuredClone(next.document))).toBe(false);
    }
  });

  it('reuses pure headings while preserving duplicates, changed bindings and explicit targets', () => {
    const base = compile(original);
    const lookup = createHeadingLookup();
    const before = createHeadingAnchors(base.document, 'scope');
    const view = lookup(before);
    const next = replay(base, compile(edited));
    expect(sameAnchorProjection(projectAnchors(base.document), projectAnchors(next.document))).toBe(true);
    // No second anchor pass: the original lookup handles newly translated keys.
    for (const [node, id] of createHeadingAnchors(next.document, 'scope').ids) expect(view.ids.get(node)).toBe(id);
    expect(view.resolve('#twin-1')).toBe('#scope-twin-1');
    for (const update of [edited.replace('## Twin', '## Other'), edited.replace('initial="2"', 'initial="3"')]) {
      const changed = replay(next, compile(update));
      expect(sameAnchorProjection(projectAnchors(next.document), projectAnchors(changed.document))).toBe(false);
    }
    const explicit = '\n\n<anchor id="target">';
    const withId = compile(original + explicit);
    const translated = replay(withId, compile(edited + explicit));
    expect(sameAnchorProjection(projectAnchors(withId.document), projectAnchors(translated.document))).toBe(false);
  });

  it('retains only anchor-independent stock subtrees when a heading changes its slug', () => {
    const source = [
      '# Objective', '## Twin', '## Twin', '[Reference](#twin-1)', 'Plain **text**',
      '<slider bind="count" label="Count" initial="2" min="0" max="9">',
      '<panel title="Section">\n\n[Reference](#twin)\n\n</panel>',
      '<anchor id="target">', '<jump to="target">View</jump>',
    ].join('\n\n');
    const first = compile(source);
    const next = replay(first, compile(source.replace('# Objective', '# Twin')));
    const reuse = createRangeReuse({ implementations: defaultReactPreset.components } as LocalReactConfig);
    const allowed = first.document.nodes.map((node, i) => reuse(node, next.document.nodes[i], true));
    expect(allowed).toEqual([false, false, false, false, true, true, false, false, false]);
    const slider = first.document.nodes[5];
    expect(reuse(slider, slider, true)).toBe(true);
    expect(reuse(slider, { ...slider }, true)).toBe(false);
    // Standard translations still accept links when the lookup did not change.
    expect(reuse(first.document.nodes[3], next.document.nodes[3])).toBe(true);
  });

  it('never treats a user renderer sharing the default manifest as a stock view', () => {
    const base = compile(original);
    const next = replay(base, compile(edited));
    const slider = (value: Result) => value.document.nodes.find(node => node.name === 'slider')!;
    const stock = defaultReactPreset.components.find(view => view.definition.name === 'slider')!;
    const allowed = (implementations: LocalReactConfig['implementations']) =>
      createRangeReuse({ implementations } as LocalReactConfig)(slider(base), slider(next));
    expect(allowed([stock])).toBe(true);
    expect(allowed([{ ...stock, render: context => context.instance.range.start }])).toBe(false);
    expect(allowed([])).toBe(false);
  });

  it('keeps the normal rendering path on diagnostics, incompatible edits and malformed nested ranges', () => {
    const source = compile(original);
    const shifted = compile(edited);
    const patch = encodeLocalResultPatch(source, shifted)!;
    const bad = (change: (wire: typeof patch, base: Result) => void) => {
      const base = structuredClone(source);
      const wire = structuredClone(patch);
      change(wire, base);
      const applied = applySharedLocalResultPatch(base, wire);
      if (applied?.ok) expect(sameRangeIdentity(base.document.nodes[1], applied.document.nodes[1])).toBe(false);
    };
    bad(wire => Object.assign(wire, { diagnostics: [{ message: 'warning' }] }));
    bad(wire => Object.assign(wire.document, { source: { from: 0, to: 1, insert: 'a' } }));
    for (const offset of [-1, 0, 0.5, original.length + 1]) bad((_wire, base) => {
      const node: LocalNode = base.document.nodes[1].children![0];
      Object.assign(node, { range: { start: offset, end: offset } });
    });
  });
});

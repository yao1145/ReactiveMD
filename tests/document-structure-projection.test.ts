import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import type { LocalDocument } from '../src/local/types';
import { createHeadingAnchors } from '../src/local/parsing/heading-anchors';
import { sameAnchorProjection, projectDocumentStructure } from '../src/react/rendering/document/view-revision';

function compile(source: string): LocalDocument {
  const result = compileLocal(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

describe('shared anchor and footnote projection', () => {
  it('keeps anchor and footnote order within nested containers', () => {
    const document = compile([
      '# Repeated',
      '> ## Repeated',
      '> Note[^nested].',
      'End[^last].',
      '[^last]: Last.',
      '[^nested]: Nested.',
    ].join('\n\n'));
    const structure = projectDocumentStructure(document);
    expect(structure.anchors.nodes.map(node => node.type)).toEqual(['heading', 'heading']);
    expect(structure.footnotes.nodes.map(node => node.type)).toEqual([
      'footnoteReference', 'footnoteReference', 'footnoteDefinition', 'footnoteDefinition',
    ]);
    const a = createHeadingAnchors(document, 'x');
    const b = createHeadingAnchors(document, 'x', true, undefined, structure.anchors.nodes);
    expect([...b.ids.values()]).toEqual([...a.ids.values()]);
  });

  it('does not invalidate literal heading projection on unrelated reactive values', () => {
    const document = compile('# Fixed\n\n<slider bind="source" label="Source" initial="2">\n');
    const updated = { ...document, initialState: { ...document.initialState, source: 3 } };
    expect(sameAnchorProjection(projectDocumentStructure(document).anchors, projectDocumentStructure(updated).anchors)).toBe(true);
  });

  it('still invalidates heading text whose nested interpolation reads initial values', () => {
    const document = compile('# Result **{{ source }}**\n\n<slider bind="source" label="Source" initial="2">\n');
    const updated = { ...document, initialState: { ...document.initialState, source: 3 } };
    expect(sameAnchorProjection(projectDocumentStructure(document).anchors, projectDocumentStructure(updated).anchors)).toBe(false);
    expect([...createHeadingAnchors(updated, 'x').ids.values()]).toEqual(['x-result-3']);
  });
});
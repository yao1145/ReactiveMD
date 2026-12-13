import { createHeadingAnchors as anchors } from '../../../local/parsing/heading-anchors';
import type { LocalNode } from '../../../local/types';

// Navigation asks only for heading IDs. Preserve HTML IDs, which compete
// for the same slugs, and all dynamic environments on interpolated titles.
// A static title cannot read from (or require computing) the initial model.
export function createHeadingAnchors(...args: Parameters<typeof anchors>) {
  const [document, namespace, includeExplicit, installed, candidates] = args;
  if (includeExplicit !== false || candidates) return anchors(...args);
  const selected: LocalNode[] = [];
  let dynamic = false;
  function collect(nodes: LocalNode[], inHeading: boolean) {
    for (const node of nodes) {
      const heading = node.type === 'heading';
      if (heading || typeof node.attrs?.id === 'string') selected.push(node);
      if (inHeading && node.type === 'interpolation') dynamic = true;
      if (node.children) collect(node.children, inHeading || heading);
    }
  }
  collect(document.nodes, false);
  const model = !dynamic && document.computations ? { ...document, computations: undefined } : document;
  return anchors(model, namespace, false, installed, selected);
}

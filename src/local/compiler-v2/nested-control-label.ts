import { replaceControlLabel } from '../compilation/session/control-label-edit';
import { shiftNodes } from '../compilation/session/prose-edit';
import { walkLocalNodes } from '../source/source-context';
import type { sourceChange } from '../source/source-change';
import type { LocalDocument, LocalNode } from '../types';

/** Plain stock panels with independently bound leaf controls. */
export function nestedNumericControls(document: LocalDocument): boolean {
  let panels = 0;
  let controls = 0;
  for (const node of walkLocalNodes(document.nodes)) {
    if (node.type !== 'component' || node.fallback) return false;
    if (node.name === 'panel') {
      if (Object.keys(node.attrs ?? {}).length || !node.children?.length) return false;
      panels++;
      continue;
    }
    const name = node.attrs?.bind;
    if ((node.name !== 'slider' && node.name !== 'number') || node.children?.length
      || typeof name !== 'string' || name.startsWith('@') || !Object.hasOwn(document.bindings, name)) return false;
    const binding = document.bindings[name];
    if (binding.type !== 'number' || binding.nodeIds.length !== 1 || binding.nodeIds[0] !== node.id) return false;
    controls++;
  }
  return panels > 0 && controls > 0 && controls === Object.keys(document.bindings).length;
}

export function editNestedControlLabel(
  document: LocalDocument, source: string, edit: ReturnType<typeof sourceChange>,
): { nodes: LocalNode[]; index: number } | undefined {
  function patch(nodes: LocalNode[]): { nodes: LocalNode[]; index: number } | undefined {
    let low = 0, high = nodes.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (nodes[middle].range.end < edit.oldTo) low = middle + 1;
      else high = middle;
    }
    const node = nodes[low];
    if (!node || node.range.start > edit.from) return;
    let replacement: LocalNode | undefined;
    if (node.name === 'panel') {
      const children = patch(node.children!);
      if (children) replacement = { ...node, children: children.nodes,
        range: { start: node.range.start, end: node.range.end + edit.delta } };
    } else {
      replacement = replaceControlLabel(node, document.source, source, edit);
    }
    if (!replacement) return;
    const revised = nodes.slice();
    revised[low] = replacement;
    if (edit.delta) shiftNodes(revised, low + 1, edit.delta);
    return { nodes: revised, index: low };
  }
  return patch(document.nodes);
}

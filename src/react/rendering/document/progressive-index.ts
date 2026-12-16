import type { LocalDocument, LocalNode } from '../../../local/types';
import type { RenderEnv } from './view-render-context';

export const PAGE = 16;

// The budget uses roughly 36px per unit. Count literal lines, not bytes:
// long links and markup need not consume any visible space. Stop scanning
// once this block alone has covered the remaining viewport.
function openingCost(node: LocalNode, remaining: number): number {
  switch (node.type) {
    case 'component':
      return node.name === 'validation' ? 0 : 2 + 2 * Math.min(6, node.children?.length ?? 0);
    case 'table':
      return Math.max(1, node.children?.length ?? 0);
    case 'list':
      return Math.max(1, Math.ceil((node.children?.length ?? 0) / 2));
    case 'paragraph':
    case 'code': {
      let lines = 1;
      if (node.type === 'paragraph') {
        for (const child of node.children ?? []) {
          if (child.type === 'break' && ++lines >= remaining * 2) break;
        }
      } else {
        const value = node.value ?? '';
        for (let at = value.indexOf('\n'); at >= 0; at = value.indexOf('\n', at + 1)) {
          if (++lines >= remaining * 2) break;
        }
      }
      return Math.ceil(lines / 2);
    }
    default:
      return 1;
  }
}

/**
 * Declarations and runtime values are global; only their visual projections
 * can wait. Index nested control owners once, without assuming source order.
 */
export function indexProgressiveRoots(document: LocalDocument, dependencies: RenderEnv['dependencies'], viewportHeight = 0) {
  const owners = new Map<string, number[]>();
  const roots = new Map<string, number>();
  const bindings = Object.entries(document.bindings);
  const stack: LocalNode[] = [];
  if (bindings.length) for (const [index, root] of document.nodes.entries()) {
    stack.push(root);
    while (stack.length) {
      const node = stack.pop()!;
      roots.set(node.id, index);
      if (node.children) for (const child of node.children) stack.push(child);
    }
  }
  for (const [key, binding] of bindings) {
    const indices: number[] = [];
    for (const id of binding.nodeIds) {
      const index = roots.get(id);
      if (index !== undefined) indices.push(index);
    }
    owners.set(key, indices);
  }

  // Count nested controls and containers too. A panel of form fields can
  // occupy an entire viewport even though the panel is only one root.
  let budget = Math.max(PAGE, Math.ceil(viewportHeight / 36));
  const ready = new Set<number>();
  const queue: number[] = [];
  const add = (index: number) => {
    if (ready.has(index)) return;
    ready.add(index);
    queue.push(index);
  };
  for (let index = 0; budget > 0 && index < document.nodes.length; index++) {
    add(index);
    budget -= openingCost(document.nodes[index], budget);
  }

  // Resolve forward declarations, computed reads, and cycles without
  // exposing an incomplete dependency graph during the first interaction.
  const seen = new Set<string>();
  const keys: string[] = [];
  while (queue.length) {
    const reads = dependencies.get(document.nodes[queue.pop()!].id);
    if (reads == null) return { first: null };
    for (const key of reads) keys.push(key);
    while (keys.length) {
      const key = keys.pop()!;
      if (seen.has(key)) continue;
      seen.add(key);
      for (const i of owners.get(key) ?? []) add(i);
      const computed = document.computations?.[key];
      if (computed?.dependencies) for (const other of computed.dependencies) keys.push(other);
    }
  }
  return { first: ready.size === document.nodes.length ? null : ready };
}

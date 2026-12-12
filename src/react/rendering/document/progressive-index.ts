import type { LocalDocument, LocalNode } from '../../../local/types';
import type { RenderEnv } from './view-render-context';

export const PAGE = 16;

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
    const root = document.nodes[index];
    if (root.type !== 'component') budget--;
    else if (root.name !== 'validation') budget -= 2 + 2 * Math.min(6, root.children?.length ?? 0);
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

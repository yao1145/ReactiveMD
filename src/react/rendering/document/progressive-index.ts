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
  const stack: LocalNode[] = [];
  for (const [index, root] of document.nodes.entries()) {
    stack.push(root);
    while (stack.length) {
      const node = stack.pop()!;
      roots.set(node.id, index);
      if (node.children) for (const child of node.children) stack.push(child);
    }
  }
  for (const [key, binding] of Object.entries(document.bindings)) {
    const indices: number[] = [];
    for (const id of binding.nodeIds) {
      const index = roots.get(id);
      if (index !== undefined) indices.push(index);
    }
    owners.set(key, indices);
  }

  // Computations may depend on each other, on externals or on a control
  // declared much later. A repeated key or owner terminates a cycle.
  function expand(previous: ReadonlySet<number>, starts: Iterable<number>) {
    const ready = new Set(previous);
    const queue: number[] = [];
    const seen = new Set<string>();
    const keys: string[] = [];
    const add = (index: number) => {
      if (ready.has(index)) return;
      ready.add(index);
      queue.push(index);
    };
    for (const start of starts) {
      for (let i = start; i < Math.min(start + PAGE, document.nodes.length); i++) add(i);
    }
    while (queue.length) {
      const reads = dependencies.get(document.nodes[queue.pop()!].id);
      if (reads == null) return null; // Undecidable reads require the entire projection.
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
    return ready.size === document.nodes.length ? null : ready;
  }

  // Estimate the first viewport plus overscan before any elements exist.
  // The observer corrects for short, hidden or unusually tall roots.
  const count = Math.max(2, Math.ceil(viewportHeight / (PAGE * 36)));
  const pages = Array.from({ length: Math.min(Math.ceil(document.nodes.length / PAGE), count) }, (_, i) => i * PAGE);
  return { expand, first: expand(new Set(), pages), start: pages.length * PAGE };
}

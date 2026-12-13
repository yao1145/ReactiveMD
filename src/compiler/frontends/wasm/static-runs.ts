import type { LocalDocument, LocalNode } from '../../../local/types';

// A root paragraph with one bare text leaf owns no declarations, lexical
// scope, display formulas or dependency reads. Keep the first paragraph in
// place as a separator (notably between an if/else pair). Retain original
// IDs, absolute ranges and the full parse budget, even for the direct runs.
function plain(node: LocalNode): boolean {
  return node.type === 'paragraph' && !node.attrs && node.children?.length === 1
    && node.children[0].type === 'text' && !node.children[0].attrs;
}

export function staticRuns(nodes: LocalNode[]) {
  if (nodes.length < 32) return;
  let from = 0;
  const members: LocalNode[] = [];
  const runs = new Map<string, LocalNode[]>();
  for (let i = 0; i < nodes.length; i++) {
    if (!plain(nodes[i])) continue;
    const first = i;
    while (i + 1 < nodes.length && plain(nodes[i + 1])) i++;
    if (i - first < 16) continue;
    for (; from <= first; from++) members.push(nodes[from]);
    runs.set(nodes[first].id, nodes.slice(from, i + 1));
    from = i + 1;
  }
  if (!runs.size) return;
  for (; from < nodes.length; from++) members.push(nodes[from]);

  function publish(document: LocalDocument) {
    const restored: LocalNode[] = [];
    const dependencies: Record<string, readonly string[] | null> = {};
    const empty: readonly string[] = Object.freeze([]);
    let count = 0;
    for (const node of document.nodes) {
      restored.push(node);
      const tail = runs.get(node.id);
      if (tail) {
        count++;
        for (const paragraph of tail) restored.push(paragraph);
      }
    }
    if (count !== runs.size || !document.dependencies) return false;
    // Preserve the dependency writer's postorder, not just its key set.
    for (const id in document.dependencies) {
      dependencies[id] = document.dependencies[id];
      const tail = runs.get(id);
      if (tail) for (const paragraph of tail) {
        dependencies[paragraph.children![0].id] = empty;
        dependencies[paragraph.id] = empty;
      }
    }
    document.nodes = restored;
    document.dependencies = Object.freeze(dependencies);
    return true;
  }
  return { members, publish };
}

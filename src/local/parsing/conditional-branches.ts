import type { LocalNode } from '../types';

/**
 * Siblings that carry no rendered block between an `<if>` and its `<else>`.
 * Block parsing already drops separator blank lines; this keeps comments and
 * whitespace-only Markdown from breaking the branch pair.
 */
function ignorable(node: LocalNode): boolean {
  if (node.type === 'comment') return true;
  if (node.type === 'text') return /^\s*$/.test(node.value ?? '');
  if (node.type === 'paragraph') {
    return (node.children ?? []).every(child => child.type === 'text' && /^\s*$/.test(child.value ?? ''));
  }
  return false;
}

export function previousConditionalSiblingIndex(nodes: readonly LocalNode[], index: number): number {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (!ignorable(nodes[cursor])) return cursor;
  }
  return -1;
}

export function nextConditionalSiblingIndex(nodes: readonly LocalNode[], index: number): number {
  for (let cursor = index + 1; cursor < nodes.length; cursor += 1) {
    if (!ignorable(nodes[cursor])) return cursor;
  }
  return -1;
}

export function conditionalBranchIssue(nodes: readonly LocalNode[], index: number): 'without-if' | 'duplicate' | undefined {
  const previous = nodes[previousConditionalSiblingIndex(nodes, index)];
  if (previous?.type === 'component' && previous.name === 'if') return;
  if (previous?.type === 'component' && previous.name === 'else') {
    return previous.attrs?.when === undefined ? 'duplicate' : undefined;
  }
  return 'without-if';
}

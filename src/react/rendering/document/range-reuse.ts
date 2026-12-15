import type { LocalNode, LocalRuntime } from '../../../local/types';
import { isTranslated, rangeIdentity, sameRangeIdentity } from '../../../local/compilation/range-identity';
import { localRuntimeNode } from '../../../local/runtime/runtime';
import type { LocalReactConfig } from '../../sdk-core';
import { isStockView } from '../../stock-view';

const independent = new Set([
  'heading', 'paragraph', 'text', 'rawBody', 'emphasis', 'strong', 'delete', 'inlineCode',
  'blockquote', 'break', 'thematicBreak', 'list', 'listItem', 'link', 'code', 'interpolation',
  'table', 'tableRow', 'tableCell', 'math', 'inlineMath', 'comment', 'definition',
]);

/** Per installed config. Unknown, deferred, slot, HTML, host and recovery
 * nodes deliberately take the normal rendering path. Never capture old IR. */
export function createRangeReuse(config: LocalReactConfig) {
  const allowed = new Set(config.implementations.filter(isStockView).map(view => view.definition.name));
  const cache = new WeakMap<object, boolean>();
  const anchorIndependent = new WeakMap<object, boolean>();
  const accepts = (node: LocalNode, anchorsChanged: boolean): boolean => {
    // The default Jump and Anchor renderers and Markdown fragments consume
    // the lookup. Walk containers too: a nested link invalidates its root.
    if (anchorsChanged && (node.type === 'heading' || node.type === 'link' || node.name === 'jump'
      || node.name === 'anchor' || (node.type !== 'component' && node.attrs))) return false;
    if (node.macroUseRange || node.attrs?.id !== undefined && node.type !== 'component') return false;
    if (node.type === 'component' ? !allowed.has(node.name ?? '') : !independent.has(node.type)) return false;
    return !node.children || node.children.every(child => accepts(child, anchorsChanged));
  };
  return (before: LocalNode, after: LocalNode, anchorsChanged = false): boolean => {
    if (before !== after && !sameRangeIdentity(before, after)) return false;
    const memo = anchorsChanged ? anchorIndependent : cache;
    const token = rangeIdentity(after);
    const known = memo.get(token);
    if (known !== undefined) return known;
    const valid = accepts(after, anchorsChanged);
    memo.set(token, valid);
    return valid;
  };
}

// The preview-to-editor API exposes absolute positions on each rendered target,
// including interpolations and nested controls. A memoized suffix leaves those
// DOM attributes behind. Refresh them before paint, not just at click time.
export function refreshTranslatedLocations(root: HTMLElement, runtime: LocalRuntime): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-rmd-source-node]')) {
    const id = el.getAttribute('data-rmd-source-node');
    const node = id && localRuntimeNode(runtime, id);
    if (!node || !isTranslated(node) || node.type !== el.getAttribute('data-rmd-source-type') || el.closest('.local-document') !== root) continue;
    const start = String(node.range.start), end = String(node.range.end);
    if (el.getAttribute('data-rmd-source-start') !== start) el.setAttribute('data-rmd-source-start', start);
    if (el.getAttribute('data-rmd-source-end') !== end) el.setAttribute('data-rmd-source-end', end);
  }
}

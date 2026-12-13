import { useMemo } from 'react';
import type { LocalNode } from '../../../local/types';
import type { createHeadingAnchors } from '../../../local/parsing/heading-anchors';

type HeadingTargets = ReturnType<typeof createHeadingAnchors>;
export type ViewAnchors = Omit<HeadingTargets, 'ids'> & { ids: Pick<HeadingTargets['ids'], 'get'> };

/**
 * Re-numbering Markdown nodes does not necessarily change a single fragment.
 * Give the view a stable lookup only when every final, namespaced heading id
 * matches in order. Explicit anchors/HTML and duplicate reassignment to a
 * retained heading always invalidate the lookup. Old render trees keep their
 * original ids; weak keys do not retain a document history.
 */
export function createHeadingLookup() {
  let cached: { input: HeadingTargets; value: ViewAnchors; ids: WeakMap<LocalNode, string> } | undefined;
  return (input: HeadingTargets): ViewAnchors => {
    if (!input.ids.size || input.anchorIds.size || input.htmlIds.size) {
      cached = undefined;
      return input;
    }
    if (cached?.input === input) return cached.value;
    if (cached && input.ids.size === cached.input.ids.size) {
      const previous = cached.input.ids.values();
      for (const [node, id] of input.ids) {
        const known = cached.ids.get(node);
        if (previous.next().value !== id || (known !== undefined && known !== id)) {
          cached = undefined;
          break;
        }
      }
      if (cached) {
        for (const [node, id] of input.ids) cached.ids.set(node, id);
        cached.input = input;
        return cached.value;
      }
    }
    const ids = new WeakMap(input.ids);
    const value = { ...input, ids };
    cached = { input, value, ids };
    return value;
  };
}

export function useHeadingLookup(input: HeadingTargets): ViewAnchors {
  const lookup = useMemo(createHeadingLookup, []);
  return lookup(input);
}

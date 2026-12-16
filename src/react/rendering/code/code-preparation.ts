import type { LocalNode } from '../../../local/types';
import { MAX_HIGHLIGHT_CHARS, normalizeLanguage, prepareTokens, primeHighlight } from './highlight';

/** Offsets and validated scopes only: never send HTML, source, or compiler
 * nodes. Consumers must match the response to the same immutable snapshot. */
export interface LocalCodeHighlights {
  /** A single transferable buffer. Each block starts with root index and word count. */
  readonly tape: Int32Array<ArrayBuffer>;
  readonly scopes: readonly string[];
}

const MAX_BLOCKS = 256;
const MAX_CHARS = 200_000;

function explicit(node: LocalNode | undefined) {
  return node?.type === 'code' && node.value && node.value.length <= MAX_HIGHLIGHT_CHARS
    && !node.value.includes('\0') ? normalizeLanguage(node.lang ?? undefined) : null;
}

/** Each pull processes a bounded batch. Yield to the Worker event loop between
 * pulls so a new edit can discard the rest. Root indices stay absolute. */
export function* prepareLocalCodeHighlights(nodes: readonly LocalNode[]): Generator<LocalCodeHighlights> {
  const words: number[] = [];
  const ids = new Map<string, number>();
  let total = 0, count = 0, batchSize = 0, batchChars = 0;
  for (const [index, node] of nodes.entries()) {
    const language = explicit(node);
    if (!language) continue;
    total += node.value!.length;
    if (total > MAX_CHARS) break;
    const tape = prepareTokens(language, node.value!, ids);
    if (tape?.length) {
      words.push(index, tape.length);
      for (const word of tape) words.push(word);
    }
    if (++count >= MAX_BLOCKS) break;
    batchChars += node.value!.length;
    if (++batchSize >= 32 || batchChars >= 16_384) {
      if (words.length) yield { tape: Int32Array.from(words), scopes: [...ids.keys()] };
      words.length = batchSize = batchChars = 0;
      ids.clear();
    }
  }
  if (words.length) yield { tape: Int32Array.from(words), scopes: [...ids.keys()] };
}

/** Warm the renderer's existing bounded cache without changing the document.
 * Invalid hints, stale replies discarded by the host, and unprepared blocks
 * all use the ordinary synchronous highlighting path. */
export function acceptLocalCodeHighlights(nodes: readonly LocalNode[], hints: LocalCodeHighlights): void {
  if (!(hints?.tape instanceof Int32Array) || !Array.isArray(hints.scopes)) return;
  const { tape, scopes } = hints;
  let previous = -1, total = 0, count = 0, at = 0;
  while (at + 2 <= tape.length && count++ < MAX_BLOCKS) {
    const index = tape[at++], length = tape[at++];
    if (index <= previous || index >= nodes.length || length <= 0 || at + length > tape.length) return;
    const words = tape.subarray(at, at + length);
    at += length;
    previous = index;
    const node = nodes[index];
    const language = explicit(node);
    if (!language) continue;
    total += node.value!.length;
    if (total > MAX_CHARS) break;
    primeHighlight(language, node.value!, words, scopes);
  }
}
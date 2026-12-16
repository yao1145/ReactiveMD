export const NODE_GAP = 40;
export const LAYER_GAP = 72;
export const EDGE_NODE_GAP = 20;
export const EDGE_LABEL_GAP = 8;
const LAYOUT_CACHE_LIMIT = 24;

export function rememberLayout<T>(cache: Map<string, Promise<T>>, key: string, pending: Promise<T>): Promise<T> {
  cache.set(key, pending);
  if (cache.size > LAYOUT_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return pending;
}

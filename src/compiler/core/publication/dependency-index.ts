// Only the dependency writer may certify an ordinary, transitively frozen
// index. A shallow Object.isFrozen check is not sufficient for caller data.
const dependencyIndexes = new WeakSet<object>();

export function publishDependencyIndex<T extends Record<string, readonly string[] | null>>(index: T): T {
  Object.setPrototypeOf(index, Object.prototype);
  dependencyIndexes.add(index);
  return Object.freeze(index);
}

export function isPublishedDependencyIndex(index: object): boolean {
  return dependencyIndexes.has(index);
}

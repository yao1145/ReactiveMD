import { isValidatedLocalComponentManifest } from '../../../sdk/manifest';

// Only the dependency writer may certify an ordinary, transitively frozen
// index. A shallow Object.isFrozen check is not sufficient for caller data.
const dependencyIndexes = new WeakSet<object>();

export function publishDependencyIndex<T extends Record<string, readonly string[] | null>>(index: T): T {
  Object.setPrototypeOf(index, Object.prototype);
  dependencyIndexes.add(index);
  return Object.freeze(index);
}

/** Write an ordinary own data property without invoking an inherited setter. */
export function setPlainDataProperty(target: object, key: string, value: unknown): void {
  if (!(key in target)) {
    (target as Record<string, unknown>)[key] = value;
  } else {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  }
}

/**
 * Publish compiler-owned data as ordinary records and arrays. Internal maps can
 * keep null prototypes; React Server Component props require ordinary records.
 * Keep undefined fields, shared references and existing frozen metadata intact.
 */
export function plainCompiledData<T>(value: T, preserveFrozen = true, owned?: ReadonlySet<object>): T {
  const seen = new Map<object, object>();
  // Adjacent input/output pairs avoid one work-item allocation per object.
  const pending: object[] = [];
  const allocate = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') return input;
    if (owned?.has(input) || preserveFrozen && (isValidatedLocalComponentManifest(input) || dependencyIndexes.has(input))) return input;
    const existing = seen.get(input);
    if (existing) return existing;
    const output = Array.isArray(input) ? new Array(input.length) : {};
    seen.set(input, output);
    pending.push(input, output);
    return output;
  };
  const result = allocate(value);
  while (pending.length) {
    const output = pending.pop()!;
    const input = pending.pop()!;
    const record = input as Record<string, unknown>;
    for (const key of Object.keys(input)) {
      setPlainDataProperty(output, key, allocate(record[key]));
    }
    if (preserveFrozen && Object.isFrozen(input)) Object.freeze(output);
  }
  return result as T;
}

import { isValidatedLocalComponentManifest } from '../../../sdk/manifest';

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
  const seen = new WeakMap<object, object>();
  const pending: {input: object; output: object}[] = [];
  const allocate = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') return input;
    if (owned?.has(input) || preserveFrozen && isValidatedLocalComponentManifest(input)) return input;
    const existing = seen.get(input);
    if (existing) return existing;
    const output = Array.isArray(input) ? new Array(input.length) : {};
    seen.set(input, output);
    pending.push({input, output});
    return output;
  };
  const result = allocate(value);
  while (pending.length) {
    const {input, output} = pending.pop()!;
    const record = input as Record<string, unknown>;
    for (const key of Object.keys(input)) {
      setPlainDataProperty(output, key, allocate(record[key]));
    }
    if (preserveFrozen && Object.isFrozen(input)) Object.freeze(output);
  }
  return result as T;
}

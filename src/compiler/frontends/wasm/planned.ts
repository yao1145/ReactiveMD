import { RECORD_WORDS as W } from './wasm';
import { Kind, invalid } from './structured';
import type { LocalNode } from '../../../local/types';
import type { ColdSyntaxFacts } from './lower';
const names = ['component', 'paragraph', 'text', 'interpolation', 'math', 'table', 'tableRow', 'tableCell'];
const alignment = [null, 'left', 'right', 'center'] as const;

// Rust has already resolved the postorder IDs and complete extent of
// each lexical subtree. Only materialize the publicly observable records.
export function plannedNodes(source: string, records: Uint32Array, ops: Uint32Array, cold: ColdSyntaxFacts) {
  let at = 0, serial = 0;
  function read(): LocalNode {
    const kind = ops[at], type = names[kind], id = 'local-' + (serial + ops[at + 1]);
    const start = ops[at + 2], end = ops[at + 3], tail = ops[at + 4] * W;
    const origin = ops[at + 5] * W, extra = ops[at + 6] * W;
    at += W;
    if (!type || start > end || end > source.length || tail > ops.length) invalid();
    const range = { start, end };
    if (kind === 2) return { type, id, range, value: source.slice(start, end) };
    if (kind === 3) return { type, id, range, value: source.slice(start + 2, end - 2).trim() };
    if (kind === 4) {
      const value = source.slice(start + 2, end - 2);
      cold.displayFormulas.push(value);
      return { type, id, range, value };
    }
    const children: LocalNode[] = [];
    while (at < tail) children.push(read());
    if (at !== tail) invalid();
    if (!kind) {
      if (records[origin] !== Kind.Tag || records[origin + 1] !== start) invalid();
      const name = source.slice(records[origin + 4], records[origin + 5]);
      const attrs = Object.create(null);
      const stop = origin + ((records[origin + 6] & 0x7fffffff) >>> 22) * W;
      for (let i = origin + W; i < stop; i += W) {
        if (records[i] !== Kind.Attribute || records[i + 5] >= end) invalid();
        const key = source.slice(records[i + 1], records[i + 2]);
        if (Object.hasOwn(attrs, key)) throw duplicateKey;
        if (key === 'css' || key === 'action-id') cold.hasAuthorOrDeclarations = true;
        attrs[key] = source.slice(records[i + 4], records[i + 5]);
      }
      cold.ownedAttrs.push(attrs);
      return { type, id, range, name, attrs, children };
    }
    if (kind === 5) {
      if (records[origin] !== Kind.Table || !extra) invalid();
      const align: (typeof alignment[number])[] = [];
      for (let i = 0; i < records[origin + 6]; i++) align.push(alignment[records[extra + i * W + 6]]);
      return { type, id, range, align, children };
    }
    return { type, id, range, children };
  }
  const duplicateKey = Symbol('duplicate');
  return (offset: number, startId: number) => {
    if (ops[at] !== 8 || ops[at + 5] * W !== offset) invalid();
    serial = startId;
    const size = ops[at + 1], stop = ops[at + 4] * W, cursor = ops[at + 6] * W;
    at += W;
    try {
      const node = read();
      if (at !== stop || cursor <= offset || cursor > records.length) invalid();
      return { node, size, cursor };
    } catch (error) {
      if (error !== duplicateKey) throw error;
      return;
    }
  };
}

import type { Diagnostic, LocalCompileResult, LocalDocument, LocalNode, LocalRecovery, SourceRange } from '../../local/types';
import { sourceChange } from '../../local/source/source-change';
import { plainParagraph } from './author-translation';
import { relocateDocument } from '../core/incremental/coordinates';
import { inheritDocumentPresentation, markPresentationRevision, presentationRevision } from '../../local/compilation/presentation-revision';
import { plainCompiledData, setPlainDataProperty } from '../core/publication/compiled-data';
import { editControlLabel, flatNumericControls } from '../core/incremental/control-label-edit';
import { inheritRangeIdentity, recordRangeShift } from '../../local/compilation/range-identity';
import { inheritControlRevision, isControlRevision, markControlRevision } from '../../local/compilation/control-revision';

/**
 * Wire protocol for incremental compile results.
 *
 * The first successful compile always exchanges the complete source and
 * result while advertising this protocol. Only after the other side has
 * acknowledged it may a request carry a UTF-16 source edit and a response
 * carry a result patch. Legacy peers keep receiving the classic full shapes.
 */
export const LOCAL_RESULT_PATCH_PROTOCOL = 'patch-v1';
export type LocalResultPatchProtocol = typeof LOCAL_RESULT_PATCH_PROTOCOL;

/** A UTF-16 source replacement: keep `[0, from)`, insert, keep `[to, end)`. */
export interface LocalSourceEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** Replacement of one group of document metadata entries. */
export interface LocalRecordPatch {
  readonly set?: Record<string, unknown>;
  readonly remove?: readonly string[];
}

/** Per-node result diff keyed by the compiler-provided stable node id. */
export interface LocalNodePatch {
  readonly id: string;
  /**
   * Complete replacement subtree. Used for nodes that do not exist in the
   * baseline and therefore cannot share any object with it.
   */
  readonly node?: LocalNode;
  /**
   * Node fields (including `range`) except `children`. Omitted for nodes that
   * only shifted or whose children changed.
   */
  readonly data?: Omit<LocalNode, 'children'>;
  /**
   * New ordered child ids. `null` removes a `children` property that the
   * baseline node had; omitted means the baseline child list is unchanged.
   */
  readonly children?: readonly string[] | null;
  /** Uniform UTF-16 range shift relative to the baseline node. */
  readonly shift?: number;
  /**
   * The complete baseline subtree is unchanged apart from a uniform range
   * shift, so no descendant records are needed.
   */
  readonly subtree?: boolean;
}

export type LocalDocumentRecordKey =
  | 'initialState'
  | 'bindings'
  | 'bindingSlots'
  | 'computations'
  | 'dependencies'
  | 'tableShapes';

/** @internal Internal wire optimization, not a public construction contract. */
export type ProsePatch = LocalResultPatch & {
  readonly document: { readonly prose: { index: number; leaf: string; ids: readonly string[] } };
};

export interface LocalDocumentPatch {
  readonly source?: LocalSourceEdit;
  readonly removed?: readonly string[];
  readonly values?: Record<string, unknown>;
  /** Root node ids in document order, when the root list changed. */
  readonly roots?: readonly string[];
  readonly nodes?: readonly LocalNodePatch[];
  readonly records?: Partial<Record<LocalDocumentRecordKey, LocalRecordPatch>>;
}

export interface LocalResultPatch {
  readonly kind: 'result-patch';
  readonly protocol: LocalResultPatchProtocol;
  readonly document: LocalDocumentPatch;
  readonly diagnostics?: Diagnostic[];
  /**
   * Result-level recovery records. Omitted when the baseline already carries
   * an equal list; `null` removes records that the previous revision had, so
   * closing a repaired construct cannot leave stale recoveries in the applied
   * baseline. An empty array is distinct from absence and is transmitted as-is.
   */
  readonly recoveries?: readonly LocalRecovery[] | null;
}

/**
 * Relative transport cost of an encoded patch and the equivalent complete
 * result. The complete result is only measured when the patch is too large to
 * be provably cheaper, so `fullBytes`/`fullNodes` stay absent otherwise.
 */
export interface LocalResultPatchCost {
  /** Estimated JSON UTF-8 bytes of the patch payload, not structured-clone bytes. */
  readonly patchBytes: number;
  /** Estimated JSON UTF-8 bytes of the complete result payload. */
  readonly fullBytes?: number;
  /** Node records carried by the patch. */
  readonly patchNodes: number;
  /** Nodes in the complete result; absent when it was not measured. */
  readonly fullNodes?: number;
  /** True when the complete result is expected to be no more expensive. */
  readonly preferFull: boolean;
  /** Which dimension made the complete result preferable. */
  readonly reason?: 'bytes' | 'nodes';
}

export interface LocalResultPatchEncoding {
  readonly patch: LocalResultPatch;
  readonly cost: LocalResultPatchCost;
}

/**
 * A patch must be strictly smaller than the equivalent complete result to be
 * worth its extra decode/apply work. At parity the complete result wins
 * because it needs no patch validation on the receiving thread.
 */
const LOCAL_RESULT_PATCH_COST_RATIO = 1;

/**
 * Patches below this size are always sent as patches. A tiny result is cheap
 * either way, and measuring every keystroke against the complete document
 * would cost more than the transport choice can save.
 */
const LOCAL_RESULT_PATCH_COST_MIN_BYTES = 4096;

const RECORD_KEYS: readonly LocalDocumentRecordKey[] = [
  'initialState',
  'bindings',
  'bindingSlots',
  'computations',
  'dependencies',
  'tableShapes',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRange(value: unknown): value is SourceRange {
  return isRecord(value)
    && typeof value.start === 'number' && Number.isFinite(value.start)
    && typeof value.end === 'number' && Number.isFinite(value.end);
}

function invalidPatch(): never {
  throw new TypeError('Invalid local compile result patch');
}

/** Structural equality for the plain, acyclic values produced by the compiler. */
export function localDataEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false;
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    const a = left as unknown[];
    const b = right as unknown[];
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!localDataEqual(a[index], b[index])) return false;
    }
    return true;
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !localDataEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Independent deep copy of compiler output. Unlike a structured clone it
 * preserves `undefined` properties and never carries frozen markers into the
 * copy, so a consumer mutating a delivered result cannot reach the scheduler's
 * internal baseline.
 */
export function cloneLocalCompileResult<T>(value: T): T {
  return plainCompiledData(value, false);
}

/** Longest-common-prefix/suffix UTF-16 edit from `before` to `after`. */
export function diffSourceEdit(before: string, after: string): LocalSourceEdit | null {
  if (typeof before !== 'string' || typeof after !== 'string') return null;
  if (before === after) return null;
  const { from, oldTo, newTo } = sourceChange(before, after);
  return { from, to: oldTo, insert: after.slice(from, newTo) };
}

function readSourceEdit(value: unknown): LocalSourceEdit | null {
  if (!isRecord(value)) return null;
  const { from, to, insert } = value;
  if (
    typeof from !== 'number' || !Number.isSafeInteger(from)
    || typeof to !== 'number' || !Number.isSafeInteger(to)
    || typeof insert !== 'string'
    || from < 0 || to < from
  ) {
    return null;
  }
  return { from, to, insert };
}

/** Apply a UTF-16 edit, returning null when the edit does not fit the source. */
export function applySourceEdit(source: string, edit: LocalSourceEdit): string | null {
  const parsed = readSourceEdit(edit);
  if (parsed === null || typeof source !== 'string') return null;
  if (parsed.to > source.length) return null;
  return source.slice(0, parsed.from) + parsed.insert + source.slice(parsed.to);
}

function nodeFields(node: LocalNode): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'children') fields[key] = value;
  }
  return fields;
}

function sameFields(left: LocalNode, right: LocalNode, skipRange = false): boolean {
  let remaining = 0;
  for (const key of Object.keys(right)) {
    if (key !== 'children' && (!skipRange || key !== 'range')) remaining++;
  }
  for (const key of Object.keys(left)) {
    if (key === 'children' || (skipRange && key === 'range')) continue;
    if (!Object.hasOwn(right, key)) return false;
    if (!localDataEqual((left as unknown as Record<string, unknown>)[key], (right as unknown as Record<string, unknown>)[key])) {
      return false;
    }
    remaining--;
  }
  return remaining === 0;
}

function sameChildIds(left: LocalNode, right: LocalNode): boolean {
  const a = left.children;
  const b = right.children;
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index].id !== b[index].id) return false;
  }
  return true;
}

/** Uniform shift of the range only, when every other field is identical. */
function rangeShift(next: LocalNode, base: LocalNode): number | null {
  if (!isRange(next.range) || !isRange(base.range)) return null;
  const delta = next.range.start - base.range.start;
  return next.range.end === base.range.end + delta && sameFields(next, base, true)
    && (delta !== 0 || localDataEqual(next.range, base.range)) ? delta : null;
}

function childrenMatchShift(next: LocalNode, base: LocalNode, delta: number): boolean {
  const a = next.children;
  const b = base.children;
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const child = a[index];
    const prior = b[index];
    if (child === prior) {
      if (delta !== 0) return false;
    } else if (rangeShift(child, prior) !== delta || !childrenMatchShift(child, prior, delta)) {
      return false;
    }
  }
  return true;
}

function indexNodes(nodes: readonly LocalNode[]): Map<string, LocalNode> {
  const index = new Map<string, LocalNode>();
  const stack = [...nodes].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    index.set(node.id, node);
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
    }
  }
  return index;
}

function collectNodePatches(
  node: LocalNode,
  base: LocalNode | undefined,
  findBase: (id: string) => LocalNode | undefined,
  out: LocalNodePatch[],
): void {
  if (node === base) return;
  if (base === undefined) {
    // A new node cannot share any object with the baseline; send its subtree.
    out.push({ id: node.id, node });
    return;
  }
  const delta = rangeShift(node, base);
  if (delta !== null && childrenMatchShift(node, base, delta)) {
    if (delta !== 0) out.push({ id: node.id, shift: delta, subtree: true });
    return;
  }
  const record: {
    id: string;
    data?: Omit<LocalNode, 'children'>;
    children?: readonly string[] | null;
    shift?: number;
  } = { id: node.id };
  if (delta === null && !sameFields(node, base)) {
    record.data = nodeFields(node) as unknown as Omit<LocalNode, 'children'>;
  } else if (delta !== null && delta !== 0) record.shift = delta;
  if (!sameChildIds(node, base)) {
    record.children = node.children === undefined ? null : node.children.map((child) => child.id);
  }
  const insertionPoint = out.length;
  if (node.children) {
    for (let index = 0; index < node.children.length; index++) {
      const child = node.children[index];
      const prior = base.children?.[index];
      collectNodePatches(child, prior?.id === child.id ? prior : findBase(child.id), findBase, out);
    }
  }
  if (Object.keys(record).length > 1) {
    out.splice(insertionPoint, 0, record);
  } else if (out.length > insertionPoint) {
    // The node itself did not change, but a descendant did. Re-resolve its
    // children so the applied tree cannot keep the stale baseline child.
    out.splice(insertionPoint, 0, { id: node.id });
  }
}

function diffRecord(base: unknown, next: Record<string, unknown>): LocalRecordPatch | null {
  if (!isRecord(base)) return { set: next };
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  for (const key of Object.keys(next)) {
    const value = next[key];
    if (!Object.hasOwn(base, key) || !localDataEqual(base[key], value)) setPlainDataProperty(set, key, value);
  }
  for (const key of Object.keys(base)) {
    if (!Object.hasOwn(next, key)) remove.push(key);
  }
  if (Object.keys(set).length === 0 && remove.length === 0) return null;
  return {
    ...(Object.keys(set).length === 0 ? {} : { set }),
    ...(remove.length === 0 ? {} : { remove }),
  };
}

interface LocalSerializedEstimate {
  bytes: number;
  nodes: number;
}

/**
 * Per-object size cache. Compiler output is treated as read-only and the
 * incremental session shares unchanged nodes between revisions, so a subtree
 * measured once is never walked again. Estimates are only used to choose a
 * transport; a stale entry can never corrupt a result.
 */
const serializedEstimates = new WeakMap<object, LocalSerializedEstimate>();

/** Count JSON escaping and UTF-8 without allocating a serialized string. */
function jsonStringBytes(value: string): number {
  let bytes=2;
  for(let index=0;index<value.length;index++){
    const code=value.charCodeAt(index);
    if(code===34||code===92){bytes+=2;continue;}
    if(code<32){bytes+=code===8||code===9||code===10||code===12||code===13?2:6;continue;}
    if(code<128){bytes++;continue;}
    if(code<2048){bytes+=2;continue;}
    if(code>=0xd800&&code<=0xdbff){
      const next=value.charCodeAt(index+1);
      if(next>=0xdc00&&next<=0xdfff){bytes+=4;index++;}else bytes+=6;
    }else bytes+=code>=0xdc00&&code<=0xdfff?6:3;
  }
  return bytes;
}

/**
 * Approximate `JSON.stringify` length of a plain compiler value without
 * building the string. Counts node-shaped objects so the same walk can report
 * how much of the document a patch would resend.
 */
function estimateSerialized(value: unknown, active: Set<object>): LocalSerializedEstimate {
  if (value === null) return { bytes: 4, nodes: 0 };
  const type = typeof value;
  if (type === 'string') return { bytes: jsonStringBytes(value as string), nodes: 0 };
  if (type === 'number') return { bytes: Number.isFinite(value) ? String(value).length : 4, nodes: 0 };
  if (type === 'boolean') return { bytes: value === true ? 4 : 5, nodes: 0 };
  if (type !== 'object') return { bytes: 0, nodes: 0 };
  const object = value as object;
  const cached = serializedEstimates.get(object);
  if (cached !== undefined) return cached;
  // Compiler data is acyclic; this guard only keeps a malformed value from
  // turning a cost estimate into a stack overflow.
  if (active.has(object)) return { bytes: 0, nodes: 0 };
  active.add(object);
  let bytes: number;
  let nodes = isNodeLike(value) ? 1 : 0;
  if (Array.isArray(value)) {
    bytes = 2;
    for (let index = 0; index < value.length; index += 1) {
      if (index > 0) bytes += 1;
      const item = estimateSerialized(value[index], active);
      bytes += item.bytes || 4;
      nodes += item.nodes;
    }
  } else {
    bytes = 2;
    let count = 0;
    for (const key in object as Record<string, unknown>) {
      if (!Object.hasOwn(object, key)) continue;
      const child = (object as Record<string, unknown>)[key];
      if (child === undefined) continue; // JSON omits undefined properties.
      if (count > 0) bytes += 1;
      count += 1;
      bytes += jsonStringBytes(key) + 1;
      const item = estimateSerialized(child, active);
      bytes += item.bytes;
      nodes += item.nodes;
    }
  }
  active.delete(object);
  const estimate: LocalSerializedEstimate = { bytes, nodes };
  serializedEstimates.set(object, estimate);
  return estimate;
}

// Count just enough real nodes to prove both transport predicates. Even
// escaped text uses at least one UTF-8 byte per UTF-16 code unit. The only
// bytes counted per node are {"id":"","type":""} and its two strings.
// A bounded walk that cannot prove a strict win falls back to the full cost.
function smallerThanDocument(next: LocalCompileResult, bytes: number, payloadNodes: number): boolean {
  const budget = 4096;
  const enumerable = Object.prototype.propertyIsEnumerable;
  if (!next.ok || payloadNodes >= budget || !enumerable.call(next, 'document')
    || typeof next.document.source !== 'string' || !enumerable.call(next.document, 'source')
    || !Array.isArray(next.document.nodes) || !enumerable.call(next.document, 'nodes')) return false;
  let lowerBound = next.document.source.length;
  const pending: LocalNode[] = [];
  const seen = new Set<LocalNode>();
  for (let i = 0; i < next.document.nodes.length; i++) {
    pending.push(next.document.nodes[i]);
    while (pending.length) {
      const node = pending.pop()!;
      if (seen.size >= budget || seen.has(node) || !isNodeLike(node)
        || !enumerable.call(node, 'id') || !enumerable.call(node, 'type')) return false;
      seen.add(node);
      lowerBound += 19 + node.id.length + node.type.length;
      if (seen.size > payloadNodes && lowerBound > bytes) return true;
      if (node.children && enumerable.call(node, 'children')) {
        if (!Array.isArray(node.children) || pending.length + node.children.length > budget) return false;
        for (let j = 0; j < node.children.length; j++) pending.push(node.children[j]);
      }
    }
  }
  return false;
}

/**
 * Decide whether `patch` is worth sending. The complete result always carries
 * the source string, so a patch no larger than it is provably cheaper; tiny
 * patches are skipped as well. Only a large patch is measured against the
 * complete result, and that comparison never serializes either document — the
 * structural estimate above allocates no JSON string.
 */
function measureResultPatchCost(patch: LocalResultPatch, next: LocalCompileResult): LocalResultPatchCost {
  const records = patch.document.nodes ?? [];
  try {
    const patchEstimate = estimateSerialized(patch, new Set<object>());
    const sourceLength = next.ok && typeof next.document.source === 'string' ? next.document.source.length : 0;
    // The complete result always carries the source string, so such a patch is
    // provably cheaper. Tiny patches are also always worth sending: the
    // comparison would cost more than it can save.
    if (patchEstimate.bytes <= Math.max(sourceLength, LOCAL_RESULT_PATCH_COST_MIN_BYTES)) {
      return { patchBytes: patchEstimate.bytes, patchNodes: records.length, preferFull: false };
    }
    let payloadNodes = 0;
    for (const record of records) {
      if (record.node !== undefined) payloadNodes += estimateSerialized(record.node, new Set<object>()).nodes;
      else if (record.data !== undefined) payloadNodes += 1;
    }
    if (smallerThanDocument(next, patchEstimate.bytes * LOCAL_RESULT_PATCH_COST_RATIO,
      payloadNodes * LOCAL_RESULT_PATCH_COST_RATIO)) {
      return { patchBytes: patchEstimate.bytes, patchNodes: records.length, preferFull: false };
    }
    const fullEstimate = estimateSerialized(next, new Set<object>());
    const bytesUnfavorable = patchEstimate.bytes * LOCAL_RESULT_PATCH_COST_RATIO >= fullEstimate.bytes;
    const nodesUnfavorable = fullEstimate.nodes > 0
      && payloadNodes * LOCAL_RESULT_PATCH_COST_RATIO >= fullEstimate.nodes;
    return {
      patchBytes: patchEstimate.bytes,
      fullBytes: fullEstimate.bytes,
      patchNodes: records.length,
      fullNodes: fullEstimate.nodes,
      preferFull: bytesUnfavorable || nodesUnfavorable,
      ...(bytesUnfavorable ? { reason: 'bytes' as const } : nodesUnfavorable ? { reason: 'nodes' as const } : {}),
    };
  } catch {
    // Measurement must never change the protocol; an unmeasurable patch is
    // still a valid patch.
    return { patchBytes: 0, patchNodes: records.length, preferFull: false };
  }
}

/**
 * Encode `next` relative to `base`. Returns null when a patch is impossible
 * (for example a failed result), in which case the caller must send the full
 * result. Only changed roots/nodes and changed metadata entries are present;
 * unchanged objects are addressed by their stable ids.
 */
export function encodeLocalResultPatch(base: LocalCompileResult, next: LocalCompileResult): LocalResultPatch | null {
  return encodeResultPatch(base,next);
}

/**
 * `encodeLocalResultPatch` plus a transport cost estimate. The patch contract
 * is unchanged; the estimate only tells the caller whether the complete
 * result would be cheaper for this same revision.
 */
export function encodeLocalResultPatchWithCost(
  base: LocalCompileResult,
  next: LocalCompileResult,
): LocalResultPatchEncoding | null {
  const patch=encodeResultPatch(base,next);
  return patch?{patch,cost:measureResultPatchCost(patch,next)}:null;
}

/**
 * Recovery records travel as one result-level list. An equal list is omitted;
 * a missing next list removes the baseline's records; an empty list stays an
 * explicit empty array so absence is never invented for strict results.
 */
function recoveriesPatch(
  base: LocalCompileResult,
  next: LocalCompileResult,
): { recoveries?: readonly LocalRecovery[] | null } {
  const before = base.recoveries;
  const after = next.recoveries;
  if (before === undefined) return after === undefined ? {} : { recoveries: after };
  if (after !== undefined && localDataEqual(before, after)) return {};
  return { recoveries: after === undefined ? null : after };
}

function encodeResultPatch(base: LocalCompileResult,next: LocalCompileResult):LocalResultPatch|null {
  try {
    if (!base.ok || !next.ok) return null;
    const baseDocument = base.document;
    const nextDocument = next.document;
    if (!isRecord(baseDocument) || !isRecord(nextDocument)) return null;
    const document: {
      source?: LocalSourceEdit;
      removed?: string[];
      values?: Record<string, unknown>;
      roots?: readonly string[];
      nodes?: readonly LocalNodePatch[];
      records?: Partial<Record<LocalDocumentRecordKey, LocalRecordPatch>>;
    } = {};
    if (typeof baseDocument.source === 'string' && typeof nextDocument.source === 'string') {
      const edit = diffSourceEdit(baseDocument.source, nextDocument.source);
      if (edit !== null) document.source = edit;
    } else if (baseDocument.source !== nextDocument.source) {
      return null;
    }

    const removed: string[] = [];
    const values: Record<string, unknown> = {};
    const records: Partial<Record<LocalDocumentRecordKey, LocalRecordPatch>> = {};
    const recordKeys = new Set<string>(RECORD_KEYS);
    const keys = new Set([...Object.keys(baseDocument), ...Object.keys(nextDocument)]);
    for (const key of keys) {
      if (key === 'source' || key === 'nodes' || recordKeys.has(key)) continue;
      const hasNext = Object.hasOwn(nextDocument, key) && nextDocument[key] !== undefined;
      const hasBase = Object.hasOwn(baseDocument, key) && baseDocument[key] !== undefined;
      if (!hasNext) {
        if (hasBase) removed.push(key);
        continue;
      }
      if (!hasBase || !localDataEqual(baseDocument[key], nextDocument[key])) {
        values[key] = nextDocument[key];
      }
    }
    for (const key of RECORD_KEYS) {
      const hasNext = Object.hasOwn(nextDocument, key) && nextDocument[key] !== undefined;
      const hasBase = Object.hasOwn(baseDocument, key) && baseDocument[key] !== undefined;
      const baseValue = hasBase ? baseDocument[key] : undefined;
      const nextValue = hasNext ? nextDocument[key] : undefined;
      if (baseValue === nextValue) continue;
      if (!hasNext) {
        if (hasBase) removed.push(key);
        continue;
      }
      if (!isRecord(nextValue)) {
        if (!hasBase || !localDataEqual(baseValue, nextValue)) values[key] = nextValue;
        continue;
      }
      if (!hasBase) {
        records[key] = { set: nextValue };
        continue;
      }
      if (!isRecord(baseValue)) {
        values[key] = nextValue;
        continue;
      }
      const record = diffRecord(baseValue, nextValue);
      if (record !== null) records[key] = record;
    }

    const baseNodes = Array.isArray(baseDocument.nodes) ? baseDocument.nodes : [];
    const nextNodes = Array.isArray(nextDocument.nodes) ? nextDocument.nodes : [];
    let rootsChanged = baseNodes.length !== nextNodes.length;
    const nodePatches: LocalNodePatch[] = [];
    let baseIndex: Map<string, LocalNode> | undefined;
    const findBase = (id: string) => (baseIndex ??= indexNodes(baseNodes)).get(id);
    for (let index = 0; index < nextNodes.length; index++) {
      const node = nextNodes[index];
      const prior = baseNodes[index];
      if (prior?.id === node.id) collectNodePatches(node, prior, findBase, nodePatches);
      else {
        rootsChanged = true;
        collectNodePatches(node, findBase(node.id), findBase, nodePatches);
      }
    }
    if (rootsChanged) document.roots = nextNodes.map((node) => node.id);
    if (nodePatches.length > 0) document.nodes = nodePatches;
    if (removed.length > 0) document.removed = removed;
    if (Object.keys(values).length > 0) document.values = values;
    if (Object.keys(records).length > 0) document.records = records;

    const patch: LocalResultPatch = {
      kind: 'result-patch',
      protocol: LOCAL_RESULT_PATCH_PROTOCOL,
      document,
      ...(localDataEqual(base.diagnostics, next.diagnostics) ? {} : { diagnostics: next.diagnostics }),
      ...recoveriesPatch(base, next),
    };
    return patch;
  } catch {
    return null;
  }
}

interface SuffixTranslation {
  readonly from: number;
  readonly limit: number;
  valid: boolean;
}

function shiftSubtree(node: LocalNode, delta: number, suffix?: SuffixTranslation): LocalNode {
  const range = node.range;
  if (!isRange(range)) invalidPatch();
  const fields = { ...node, range: { start: range.start + delta, end: range.end + delta } };
  if (node.children) fields.children = node.children.map((child) => shiftSubtree(child, delta, suffix));
  else if (Object.hasOwn(fields, 'children')) delete fields.children;
  // A wire shift alone is not a proof. All descendants must be bounded
  // inside the source suffix that the validated edit copied verbatim.
  if (suffix?.valid) {
    if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end)
      || range.start < suffix.from || range.start > range.end || range.end > suffix.limit) {
      suffix.valid = false;
    } else {
      inheritRangeIdentity(node, fields);
    }
  }
  return fields;
}

// The Worker has already compared every shifted subtree. Reconstruct only
// the affected roots, without indexing the document or resolving child IDs.
function applyProsePatch(base: Extract<LocalCompileResult, { ok: true }>, patch: LocalDocumentPatch & { prose?: unknown }): LocalCompileResult | null {
  const { source: edit, prose } = patch;
  const before = base.document;
  if (!edit || !isRecord(prose) || typeof prose.index !== 'number' || typeof prose.leaf !== 'string'
    || !Array.isArray(prose.ids) || Object.keys(patch).length !== 2
    || before.macroConfigKey || before.html || before.capabilities || before.documentExpressions || before.documentExpressionsV2) return null;
  const { index, ids, leaf } = prose;
  if (!Number.isSafeInteger(index) || index < 0 || index >= before.nodes.length
    || ids.length !== before.nodes.length - index) return null;
  const root = before.nodes[index];
  const text = plainParagraph(root, before.source);
  const source = applySourceEdit(before.source, edit);
  if (!text || source === null || text.id !== leaf || root.id !== ids[0]
    || edit.from < root.range.start || edit.to > root.range.end) return null;
  const delta = source.length - before.source.length;
  const range = { start: root.range.start, end: root.range.end + delta };
  const value = source.slice(range.start, range.end);
  const replacement = { ...root, range, children: [{ ...text, range: { ...range }, value }] };
  if (!delta || !plainParagraph(replacement, source)) return null;
  const nodes = before.nodes.slice();
  nodes[index] = replacement;
  const proof = { from: edit.to, limit: before.source.length, valid: true };
  for (let i = index + 1; i < nodes.length; i++) {
    if (nodes[i].id !== ids[i - index]) return null;
    nodes[i] = shiftSubtree(nodes[i], delta, proof);
    if (!proof.valid) return null;
  }
  const document = relocateDocument(before, source, nodes, { from: edit.from, to: edit.to, inserted: edit.insert.length });
  recordRangeShift(before, document, true);
  if (!presentationRevision(before)) markPresentationRevision(before, false);
  inheritDocumentPresentation(before, document, replacement);
  return { ...base, document };
}

/** Apply the standard wire patch while retaining the control presentation proof. */
export function applySharedLocalResultPatch(base: LocalCompileResult, patch: LocalResultPatch): LocalCompileResult | null {
  try {
    if (base.ok && base.diagnostics.length === 0 && base.recoveries === undefined
      && patch.kind === 'result-patch' && patch.protocol === LOCAL_RESULT_PATCH_PROTOCOL
      && patch.diagnostics === undefined && patch.recoveries === undefined) {
      if ('prose' in patch.document) return applyResultPatch(base, patch, true);
      const { source, nodes, roots, values, records, removed } = patch.document;
      if (source && Array.isArray(nodes) && nodes.length
        && roots === undefined && values === undefined && records === undefined && removed === undefined
        && (isControlRevision(base.document) || flatNumericControls(base))) {
        const edited = applySourceEdit(base.document.source, source);
        if (edited !== null) {
          const { from, to, insert } = source;
          const delta = insert.length - (to - from);
          const change = editControlLabel(base, edited, { from, oldTo: to, newTo: from + insert.length, delta });
          if (change) {
            const changed = change.result.document.nodes[change.index];
            const expectedShifts = delta ? base.document.nodes.length - change.index - 1 : 0;
            const first = nodes[0];
            if (nodes.length === expectedShifts + 1 && first?.id === changed.id
              && first.node === undefined && first.children === undefined && first.shift === undefined
              && first.subtree === undefined && localDataEqual(first.data, nodeFields(changed))) {
              let valid = true;
              for (let index = 1; index < nodes.length; index++) {
                const entry = nodes[index];
                if (entry?.id === base.document.nodes[change.index + index].id && entry.shift === delta
                  && entry.subtree === true && entry.node === undefined && entry.data === undefined
                  && entry.children === undefined) continue;
                valid = false;
                break;
              }
              if (valid) {
                if (!isControlRevision(base.document)) markControlRevision(base.document);
                inheritControlRevision(base.document, change.result.document);
                return change.result;
              }
            }
          }
        }
      }
    }
  } catch { /* Malformed input takes the regular patch validation path. */ }
  return applyResultPatch(base, patch, true);
}

function isNodeLike(value: unknown): value is LocalNode {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.type === 'string'
    && isRange(value.range);
}

function applyRecordPatch(base: unknown, patch: unknown): Record<string, unknown> {
  if (!isRecord(patch)) invalidPatch();
  if (patch.set !== undefined && !isRecord(patch.set)) invalidPatch();
  if (patch.remove !== undefined && !Array.isArray(patch.remove)) invalidPatch();
  const output: Record<string, unknown> = {};
  if (isRecord(base)) {
    for (const key of Object.keys(base)) setPlainDataProperty(output, key, base[key]);
  } else if (base !== undefined) {
    invalidPatch();
  }
  if (patch.set) {
    for (const [key, value] of Object.entries(patch.set)) {
      Object.defineProperty(output, key, {
        value: cloneLocalCompileResult(value),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  if (patch.remove) {
    for (const key of patch.remove as unknown[]) {
      if (typeof key !== 'string') invalidPatch();
      delete output[key];
    }
  }
  return output;
}

/**
 * Apply a result patch to a baseline without mutating it. Unchanged nodes are
 * reused by reference; changed, added and shifted nodes become new objects.
 * Malformed or stale patches return null so the caller can request a full
 * result instead of trusting partial data.
 */
export function applyLocalResultPatch(base: LocalCompileResult, patch: LocalResultPatch): LocalCompileResult | null {
  return applyResultPatch(base, patch, false);
}

function applyResultPatch(base: LocalCompileResult, patch: LocalResultPatch, shared: boolean): LocalCompileResult | null {
  try {
    if (!base.ok || !isRecord(patch)) return null;
    if (patch.kind !== 'result-patch' || patch.protocol !== LOCAL_RESULT_PATCH_PROTOCOL) return null;
    const documentPatch = patch.document;
    if (!isRecord(documentPatch)) return null;
    // Accept the internal shape on both receivers. Never fall through to
    // ordinary patch application if a compact envelope fails validation.
    if ('prose' in documentPatch) {
      if (base.diagnostics.length || base.recoveries !== undefined
        || patch.diagnostics !== undefined || patch.recoveries !== undefined) return null;
      return applyProsePatch(base, documentPatch);
    }
    const baseDocument = base.document;
    if (!isRecord(baseDocument)) return null;

    const document: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(baseDocument)) {
      Object.defineProperty(document, key, { value, enumerable: true, configurable: true, writable: true });
    }

    if (documentPatch.removed !== undefined) {
      if (!Array.isArray(documentPatch.removed)) return null;
      for (const key of documentPatch.removed) {
        if (typeof key !== 'string' || key === 'nodes' || key === 'source') return null;
        delete document[key];
      }
    }
    if (documentPatch.values !== undefined) {
      if (!isRecord(documentPatch.values)) return null;
      for (const [key, value] of Object.entries(documentPatch.values)) {
        if (key === 'nodes' || key === 'source') return null;
        Object.defineProperty(document, key, {
          value: cloneLocalCompileResult(value),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    if (documentPatch.records !== undefined) {
      if (!isRecord(documentPatch.records)) return null;
      for (const key of Object.keys(documentPatch.records)) {
        if (!(RECORD_KEYS as readonly string[]).includes(key)) return null;
        const recordPatch = documentPatch.records[key as LocalDocumentRecordKey];
        if (recordPatch === undefined) continue;
        document[key] = applyRecordPatch(baseDocument[key], recordPatch);
      }
    }

    let source = typeof baseDocument.source === 'string' ? baseDocument.source : null;
    if (source === null) return null;
    let suffix: SuffixTranslation | undefined;
    let hasShift = false;
    if (documentPatch.source !== undefined) {
      const edit = readSourceEdit(documentPatch.source);
      if (edit === null) return null;
      const edited = applySourceEdit(source, edit);
      if (edited === null) return null;
      if (shared && source.length !== edited.length && base.diagnostics.length === 0
        && !base.recoveries && !patch.diagnostics && !patch.recoveries) {
        suffix = { from: edit.to, limit: source.length, valid: true };
      }
      source = edited;
    }
    document.source = source;
    const sourceDelta = source.length - base.document.source.length;

    const baseNodes = Array.isArray(baseDocument.nodes) ? baseDocument.nodes as LocalNode[] : [];
    const baseIndex = indexNodes(baseNodes);
    const patchById = new Map<string, LocalNodePatch>();
    if (documentPatch.nodes !== undefined) {
      if (!Array.isArray(documentPatch.nodes)) return null;
      for (const entry of documentPatch.nodes) {
        if (!isRecord(entry) || typeof entry.id !== 'string' || patchById.has(entry.id)) return null;
        patchById.set(entry.id, entry as unknown as LocalNodePatch);
      }
    }

    let roots: string[];
    if (documentPatch.roots !== undefined) {
      if (!Array.isArray(documentPatch.roots)) return null;
      roots = [];
      for (const id of documentPatch.roots) {
        if (typeof id !== 'string') return null;
        roots.push(id);
      }
    } else {
      roots = baseNodes.map((node) => node.id);
    }

    const cache = new Map<string, LocalNode>();
    const applying = new Set<string>();
    const resolve = (id: string): LocalNode => {
      const cached = cache.get(id);
      if (cached !== undefined) return cached;
      if (applying.has(id)) invalidPatch();
      const record = patchById.get(id);
      const baseNode = baseIndex.get(id);
      if (record === undefined) {
        if (baseNode === undefined) invalidPatch();
        cache.set(id, baseNode);
        return baseNode;
      }
      if (!isRecord(record)) invalidPatch();
      if (record.node !== undefined) {
        if (record.data !== undefined || record.children !== undefined || record.shift !== undefined || record.subtree) {
          invalidPatch();
        }
        if (!isNodeLike(record.node) || record.node.id !== id) invalidPatch();
        const replacement = cloneLocalCompileResult(record.node);
        cache.set(id, replacement);
        return replacement;
      }
      if (baseNode === undefined && record.data === undefined) invalidPatch();
      if (record.subtree !== undefined && record.subtree !== true) invalidPatch();
      if (record.shift !== undefined && (!Number.isSafeInteger(record.shift))) invalidPatch();
      if (record.data !== undefined && record.shift !== undefined) invalidPatch();
      if (record.children !== undefined && record.children !== null) {
        if (!Array.isArray(record.children) || record.children.some((child) => typeof child !== 'string')) {
          invalidPatch();
        }
      }
      applying.add(id);
      let output: LocalNode;
      if (record.subtree === true) {
        if (baseNode === undefined || record.shift === undefined || record.data !== undefined || record.children !== undefined) {
          invalidPatch();
        }
        const proof = suffix && sourceDelta === record.shift ? suffix : undefined;
        if (proof) {
          proof.valid = true;
          hasShift = true;
        }
        output = shiftSubtree(baseNode, record.shift, proof);
      } else {
        let fields: Record<string, unknown>;
        if (record.data !== undefined) {
          if (!isRecord(record.data)) invalidPatch();
          fields = cloneLocalCompileResult(record.data) as unknown as Record<string, unknown>;
          delete fields.children;
          if (fields.id !== id) invalidPatch();
        } else {
          if (baseNode === undefined) invalidPatch();
          fields = nodeFields(baseNode);
          if (record.shift !== undefined) {
            if (!isRange(fields.range)) invalidPatch();
            fields.range = {
              start: (fields.range as SourceRange).start + record.shift,
              end: (fields.range as SourceRange).end + record.shift,
            };
          }
        }
        let nextChildIds: string[] | null | undefined;
        if (record.children !== undefined) {
          nextChildIds = record.children === null ? null : [...record.children];
        } else {
          const baseChildren = baseNode?.children;
          nextChildIds = baseChildren === undefined ? undefined : baseChildren.map((child) => child.id);
        }
        if (nextChildIds === null) delete fields.children;
        else if (nextChildIds !== undefined) fields.children = nextChildIds.map(resolve);
        output = fields as unknown as LocalNode;
      }
      applying.delete(id);
      cache.set(id, output);
      return output;
    };

    const nodes = roots.map(resolve);
    if (shared) recordRangeShift(base.document, document as unknown as LocalDocument, hasShift);
    document.nodes = documentPatch.roots === undefined && documentPatch.nodes === undefined
      ? baseDocument.nodes
      : nodes;
    const diagnostics = patch.diagnostics === undefined
      ? base.diagnostics
      : (Array.isArray(patch.diagnostics) ? cloneLocalCompileResult(patch.diagnostics) : invalidPatch());
    if (patch.recoveries !== undefined && patch.recoveries !== null && !Array.isArray(patch.recoveries)) {
      return null;
    }
    // `null` removes records the baseline carried; omission keeps an equal
    // baseline list. A result that never had recoveries stays without the key.
    // A phase-aware baseline keeps its resolved status on patched results.
    const status = base.status === undefined ? {} : { status: base.status };
    if (patch.recoveries === null) {
      return { ok: true, document: document as unknown as LocalDocument, diagnostics, ...status };
    }
    const recoveries = patch.recoveries === undefined
      ? base.recoveries
      : cloneLocalCompileResult([...patch.recoveries]);
    return {
      ok: true,
      document: document as unknown as LocalDocument,
      diagnostics,
      ...status,
      ...(recoveries === undefined ? {} : { recoveries }),
    };
  } catch {
    return null;
  }
}

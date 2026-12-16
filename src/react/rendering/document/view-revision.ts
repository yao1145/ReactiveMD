import type { Diagnostic, LocalDocument, LocalNode, LocalRuntime, LocalValue } from '../../../local/types';
import type { LocalThemeDefinition } from '../../../themes/document-theme';
import { useRef } from 'react';
import { sameRangeIdentity } from '../../../local/compilation/range-identity';
import type { LocalComponentDefinition } from '../../../sdk/types';
import {
  collectNodeDependencies,
  EMPTY_DEPENDENCY_INDEX,
  type DependencyIndex,
  type NodeDependencies,
} from '../../../local/compilation/dependencies';
import {walkLocalNodes} from '../../../local/source/source-context';
import { anchorRuleAttributes } from '../../../local/parsing/heading-anchors';
import { validationDiagnosticNodeId, validationRangeKey, validationRuleIndicesByRange } from '../../../local/evaluation/validation';

/**
 * Projections and memoization used to keep a rendered document's memo boundaries stable
 * while the source is recompiled. Structural sharing from the incremental
 * compiler means an unchanged node keeps its object identity, so identity
 * comparison is enough for every projection whose result is derived solely
 * from those nodes.
 */

export interface AnchorProjection {
  /** Nodes that can contribute a heading slug, `<anchor>` or explicit DOM id. */
  readonly nodes: readonly LocalNode[];
  /** Initial values and constants feed interpolations inside heading text. */
  readonly metadata: string;
}

export interface FootnoteProjection {
  readonly nodes: readonly LocalNode[];
}

/**
 * Stable handle over the current dependency index. The index itself changes
 * whenever a node id is recompiled, but the handle keeps its identity so a
 * memoized block is never invalidated merely because an unrelated block was
 * added or removed. Reads always observe the latest index for this render.
 */
export interface DependencyLookup {
  get(nodeId: string): NodeDependencies | undefined;
}

function localValueKey(value: LocalValue | undefined): string {
  if (Array.isArray(value)) return `a[${value.map((entry) => JSON.stringify(entry)).join(',')}]`;
  return `${typeof value}:${JSON.stringify(value)}`;
}

/** Only a heading containing an interpolation reads these values. */
function dynamicAnchorValues(document: LocalDocument): string {
  let initial = '';
  const initialState = document.initialState ?? {};
  for (const key of Object.keys(initialState).sort()) {
    initial += `${key}=${localValueKey(initialState[key])}\u0001`;
  }
  let computations = '';
  const metadata = document.computations ?? {};
  for (const key of Object.keys(metadata).sort()) {
    const computation = metadata[key];
    if (!computation) continue;
    computations += `${key}\u0000${computation.kind}\u0000${computation.source}\u0000${localValueKey(computation.value)}\u0002`;
  }
  return `${initial}\u0003${computations}`;
}

/** Collect both document-wide projections before React starts mounting roots. */
export function projectDocumentStructure(
  document: LocalDocument,
  installed?: readonly LocalComponentDefinition[],
): { anchors: AnchorProjection; footnotes: FootnoteProjection } {
  const anchors: LocalNode[] = [];
  const footnotes: LocalNode[] = [];
  const attributes = anchorRuleAttributes(document, installed);
  let dynamicHeading = false;
  for (const node of walkLocalNodes(document.nodes)) {
    if (node.type === 'heading') {
      anchors.push(node);
      if (!dynamicHeading && node.children) {
        for (const child of walkLocalNodes(node.children)) {
          if (child.type === 'interpolation') {
            dynamicHeading = true;
            break;
          }
        }
      }
    } else if (node.type === 'component' || node.type === 'hostComponent') {
      const attribute = attributes.get(node.name ?? '');
      if (attribute !== undefined && typeof node.attrs?.[attribute] === 'string') anchors.push(node);
    } else if (typeof node.attrs?.id === 'string') {
      anchors.push(node);
    }
    if (node.type === 'footnoteDefinition' || node.type === 'footnoteReference') footnotes.push(node);
  }
  // Changing anchor rules still invalidates explicit ids. Ordinary headings
  // don't need to stringify every component binding on document open.
  const rules = anchors.length ? JSON.stringify([...attributes].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : '';
  const values = dynamicHeading ? dynamicAnchorValues(document) : '';
  return {
    anchors: { nodes: anchors, metadata: values + '\u0003' + rules },
    footnotes: { nodes: footnotes },
  };
}

export function projectAnchors(document: LocalDocument, installed?: readonly LocalComponentDefinition[]): AnchorProjection {
  return projectDocumentStructure(document, installed).anchors;
}

export function sameAnchorProjection(previous: AnchorProjection, next: AnchorProjection): boolean {
  if (previous.metadata !== next.metadata) return false;
  if (previous.nodes.length !== next.nodes.length) return false;
  let translated = false;
  for (let index = 0; index < previous.nodes.length; index++) {
    const before = previous.nodes[index], after = next.nodes[index];
    if (before === after) continue;
    if (!sameRangeIdentity(before, after)) return false;
    translated = true;
  }
  // Only the heading lookup is token-aware. Explicit anchors and HTML ids
  // still depend on the original keys; do not reuse mixed projections.
  return !translated || previous.nodes.every(node => node.type === 'heading' && node.attrs?.id === undefined);
}

export function projectFootnotes(document: LocalDocument): FootnoteProjection {
  return projectDocumentStructure(document).footnotes;
}

export function sameFootnoteProjection(previous: FootnoteProjection, next: FootnoteProjection): boolean {
  if (previous.nodes.length !== next.nodes.length) return false;
  for (let index = 0; index < previous.nodes.length; index += 1) {
    if (previous.nodes[index] !== next.nodes[index]) return false;
  }
  return true;
}

/** Content equality for a persisted or recomputed dependency index. */
export function dependencyIndexEqual(previous: DependencyIndex, next: DependencyIndex): boolean {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const [id, values] of next) {
    const other = previous.get(id);
    if (other === undefined) return false;
    if (other === values) continue;
    if (other === null || values === null) return false;
    if (other.length !== values.length) return false;
    for (let index = 0; index < values.length; index += 1) {
      if (other[index] !== values[index]) return false;
    }
  }
  return true;
}

/**
 * Validation rendering reads the rule set and the node ids each field binds
 * to. Both are compared by content so a prose-only edit keeps the same
 * context value (and does not invalidate every memoized block).
 */
export function validationProjectionKey(document: LocalDocument): string {
  const rules = Array.isArray(document.validations) ? document.validations : [];
  let key = '';
  for (const rule of rules) {
    key += `${rule.nodeId}\u0000${rule.expression}\u0000${rule.message}\u0000`
      + `${(rule.fields ?? []).join(',')}\u0001`;
  }
  key += '\u0002';
  for (const name of Object.keys(document.bindings).sort()) {
    const binding = document.bindings[name];
    key += `${name}\u0000${binding.type}\u0000${(binding.nodeIds ?? []).join(',')}\u0000`
      + `${(binding.options ?? []).join(',')}\u0003`;
  }
  return key;
}

/**
 * Semantic signature of validation results. The rule's node ID distinguishes
 * macro instances even when the code, message and authored range coincide.
 */
export function validationDiagnosticKey(
  document: LocalDocument,
  diagnostics: readonly Pick<Diagnostic, 'code' | 'message' | 'range' | 'details'>[],
): string {
  const rules = Array.isArray(document.validations) ? document.validations : [];
  const ruleByRange = validationRuleIndicesByRange(rules);
  return diagnostics
    .map((item) => {
      const rule = validationDiagnosticNodeId(item) ?? ruleByRange.get(validationRangeKey(item.range)) ?? item.range.start;
      return `${rule}:${item.code}\u0000${item.message}`;
    })
    .join('\u0001');
}

/**
 * The scalar inputs of one memoized block. Everything else a block needs
 * travels through `env` (kept stable by the projections above) and through
 * the runtime subscription.
 */
export interface BlockComparisonInputs {
  readonly node: LocalNode;
  readonly visible: boolean;
  readonly resetToken: number;
  readonly env: unknown;
  readonly depValues: readonly LocalValue[] | null;
}

/**
 * A block subtree re-renders only when the bindings it (or a descendant) reads
 * changed. `null` depValues means the dependencies could not be decided, so
 * the block keeps the pre-memoization behavior of re-rendering on every
 * revision.
 */
export function blockInputsEqual(previous: BlockComparisonInputs, next: BlockComparisonInputs,
  sameProjection = previous.node === next.node && previous.env === next.env): boolean {
  if (!sameProjection || previous.visible !== next.visible || previous.resetToken !== next.resetToken) {
    return false;
  }
  if (previous.depValues === null || next.depValues === null) return false;
  if (previous.depValues.length !== next.depValues.length) return false;
  for (let index = 0; index < previous.depValues.length; index += 1) {
    if (!Object.is(previous.depValues[index], next.depValues[index])) return false;
  }
  return true;
}

export function runtimeRevision(runtime: LocalRuntime): number {
  try {
    return runtime.snapshot().revision;
  } catch {
    return 0;
  }
}

/* ---------------------------------------------------------------- theming */

/**
 * Stable content signature for the host manifest. Hosts frequently construct
 * a fresh array on every render; resolving by content keeps the theme memo
 * (and its diagnostics effect) from firing again for an identical manifest.
 */
export function themesSignature(themes?: readonly LocalThemeDefinition[]): string {
  if (!Array.isArray(themes) || themes.length === 0) return '';
  try {
    return themes
      .map((theme) => {
        if (!theme || typeof theme !== 'object') return '';
        const schemes = Array.isArray(theme.colorSchemes)
          ? theme.colorSchemes.join('\u0001')
          : '';
        return `${theme.name}\u0000${theme.protocol}\u0000${schemes}`;
      })
      .join('\u0002');
  } catch {
    return '';
  }
}

export function diagnosticsSignature(diagnostics: Diagnostic[]): string {
  return diagnostics
    .map((item) => `${item.code}\u0000${item.range.start}\u0000${item.range.end}\u0000${item.message}`)
    .join('\u0001');
}

/** Merge diagnostic groups without reporting the same warning twice. */
export function composeDiagnostics(...groups: Diagnostic[][]): Diagnostic[] {
  const seen = new Set<string>();
  const merged: Diagnostic[] = [];
  for (const group of groups) {
    for (const item of group) {
      const key = `${item.code}\u0000${item.range.start}\u0000${item.range.end}\u0000${item.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

/* ------------------------------------------------------------ state hooks */
interface ProjectionCache<P, T> {
  identity: object;
  projection: P;
  value: T;
}

/**
 * Memoize a value derived from a document while comparing only its relevant
 * projection. An edit that leaves the projection untouched keeps both the
 * previous value and its identity, so `env` (and every memoized block keyed on
 * it) stays stable across recompiles.
 */
export function useProjectedMemo<P, T>(
  document: LocalDocument,
  project: (document: LocalDocument) => P,
  equal: (previous: P, next: P) => boolean,
  compute: (projection: P) => T,
  identity: object = document,
): T {
  const cache = useRef<ProjectionCache<P, T> | null>(null);
  let entry = cache.current;
  if (!entry || entry.identity !== identity) {
    const projection = project(document);
    if (entry && equal(entry.projection, projection)) {
      entry = { identity, projection, value: entry.value };
    } else {
      entry = { identity, projection, value: compute(projection) };
    }
    cache.current = entry;
  }
  return entry.value;
}

interface DependencyIndexCache {
  document: LocalDocument | null;
  installed: readonly LocalComponentDefinition[] | null;
  index: DependencyIndex;
  persisted?: LocalDocument['dependencies'];
  lookup: DependencyLookup;
}

/**
 * A stable handle over the document's dependency index. The index is removed
 * from `env` identity on purpose: recompiling one block changes node ids in
 * the index without changing what any other block reads.
 */
export function useDependencyIndex(
  document: LocalDocument,
  installed: readonly LocalComponentDefinition[],
): DependencyLookup {
  const cache = useRef<DependencyIndexCache | null>(null);
  let entry = cache.current;
  if (!entry) {
    entry = {
      document: null,
      installed: null,
      index: EMPTY_DEPENDENCY_INDEX,
      lookup: { get(nodeId) {
        const data = cache.current?.persisted;
        // Match Object.entries' own enumerable keys, including for a document
        // deserialized from a host. No second copy is needed just for lookup.
        if (data) return Object.prototype.propertyIsEnumerable.call(data, nodeId) ? data[nodeId] : undefined;
        return cache.current?.index.get(nodeId);
      } },
    };
    cache.current = entry;
  }
  if (entry.installed === installed && document.dependencies !== undefined
    && entry.document?.dependencies === document.dependencies) {
    entry.document = document;
  } else if (entry.document !== document || entry.installed !== installed) {
    let index: DependencyIndex;
    entry.persisted = document.dependencies;
    try {
      index = entry.persisted ? EMPTY_DEPENDENCY_INDEX : collectNodeDependencies(document, installed);
    } catch {
      index = EMPTY_DEPENDENCY_INDEX;
    }
    entry.index = index;
    entry.document = document;
    entry.installed = installed;
  }
  return entry.lookup;
}

/* ------------------------------------------------------- parameter bridge */

/** Defensive copy of host-supplied parameter values. */
export function cloneParameterValues(
  values: Readonly<Record<string, LocalValue>>,
): Record<string, LocalValue> {
  const copy: Record<string, LocalValue> = {};
  for (const [key, value] of Object.entries(values)) {
    copy[key] = Array.isArray(value) ? value.slice() : value;
  }
  return copy;
}

function parameterValueEqual(a: LocalValue | undefined, b: LocalValue | undefined): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((entry, index) => entry === b[index]);
  }
  return a === b;
}

export function parameterRecordsEqual(
  a: Readonly<Record<string, LocalValue>>,
  b: Readonly<Record<string, LocalValue>>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(b, key) || !parameterValueEqual(a[key], b[key])) return false;
  }
  return true;
}

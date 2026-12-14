import type { LocalDocument, LocalNode, SourceRange } from '../../../local/types';
import type { SourceEdit } from './revision';

export function move(range: SourceRange, from: number, to: number, delta: number): SourceRange {
  if (!delta || range.end <= from) return range;
  if (range.start >= to) return { start: range.start + delta, end: range.end + delta };
  return { start: range.start, end: range.end + delta };
}

function relocateEntries<T extends { range: SourceRange }>(
  entries: Record<string, T>, range: (value: SourceRange) => SourceRange,
): Record<string, T> {
  let shifted: Record<string, T> | undefined;
  for (const [key, entry] of Object.entries(entries)) {
    const next = range(entry.range);
    if (entry.range !== next) {
      shifted ??= { ...entries };
      Object.defineProperty(shifted, key, { value: { ...entry, range: next }, enumerable: true, writable: true, configurable: true });
    }
  }
  return shifted ?? entries;
}

/** Rebase positional metadata for presentation-only changes. */
export function relocateDocument(doc: LocalDocument, source: string, nodes: LocalNode[], edit: SourceEdit): LocalDocument {
  if (source.length === doc.source.length) return { ...doc, source, nodes };
  const delta = source.length - doc.source.length;
  const range = (value: SourceRange) => move(value, edit.from, edit.to, delta);
  const validations = delta && doc.validations?.some(item => item.range.end > edit.from)
    ? doc.validations.map(item => ({ ...item, range: range(item.range) })) : doc.validations;
  let dynamicConstraints = doc.dynamicConstraints;
  if (delta && dynamicConstraints) {
    dynamicConstraints = Object.fromEntries(Object.entries(dynamicConstraints).map(([id, constraints]) =>
      [id, Object.fromEntries(Object.entries(constraints).map(([name, constraint]) =>
        [name, constraint.offset < edit.to ? constraint : { ...constraint, offset: constraint.offset + delta }]))]));
  }
  return {
    ...doc, source,
    nodes,
    ...(delta && doc.versionDeclaration && { versionDeclaration: { ...doc.versionDeclaration, range: range(doc.versionDeclaration.range) } }),
    ...(delta && doc.themeRange && { themeRange: range(doc.themeRange) }),
    ...(delta && doc.computations && { computations: relocateEntries(doc.computations, range) }),
    ...(delta && doc.externals && { externals: relocateEntries(doc.externals, range) }),
    ...(validations && { validations }),
    ...(dynamicConstraints && { dynamicConstraints }),
  };
}

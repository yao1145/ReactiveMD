import type { LocalValue } from '../types';

const DYNAMIC_OPTION_IDS = new Set([
  'reactive-md/select', 'reactive-md/choices', 'reactive-md/radio-group', 'reactive-md/multi-select',
]);

type ChoiceComponent = { readonly id: string; readonly replaces?: unknown } | undefined;

export function usesDynamicOptions(component: ChoiceComponent): boolean {
  return component !== undefined && component.replaces === undefined && DYNAMIC_OPTION_IDS.has(component.id);
}

export function usesGeneratedChart(component: ChoiceComponent, rows: unknown): boolean {
  return component?.id === 'reactive-md/chart' && component.replaces === undefined && rows !== undefined;
}

export function usesGeneratedSelection(component: ChoiceComponent, rows: unknown): boolean {
  return (component?.id === 'reactive-md/data-table' && component.replaces === undefined)
    || usesGeneratedChart(component, rows);
}

/** The same option domain is used for rendering, writes and reconciliation. */
export function optionValues(value: LocalValue): string[] | null {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return null;
  return [...new Set((value as string[]).filter(item => item !== ''))];
}

/** Keep the original string, including whitespace, in the public binding. */
export function generatedRowKey(value: LocalValue | undefined): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

export function generatedRowLocals(
  item: LocalValue,
  index: number,
  dependencies: readonly string[],
  read: (name: string) => LocalValue,
): Record<string, LocalValue> {
  const locals: Record<string, LocalValue> = { item, index };
  for (const name of dependencies) {
    if (Object.hasOwn(locals, name)) continue;
    Object.defineProperty(locals, name, { enumerable: true, get: () => read(name) });
  }
  return locals;
}

/**
 * Pure selection reconciliation for dynamic option sources. Returns the value
 * the binding must hold, or null when the stored selection is already
 * consistent. Options are deduplicated in source order; empty option values are
 * ignored. A multi-select keeps only stored strings that name a current option,
 * in option order, capped by `maxSelected`.
 */
export function normalizeDynamicSelection(
  options: readonly string[],
  stored: LocalValue | readonly string[] | readonly number[],
  multiple: boolean,
  maxSelected?: number,
): string | string[] | null {
  const values: string[] = [];
  const known = new Set<string>();
  for (const option of options) {
    if (typeof option !== 'string' || option === '' || known.has(option)) continue;
    known.add(option);
    values.push(option);
  }
  if (!multiple) {
    if (values.length === 0) {
      return typeof stored === 'string' && stored !== '' ? '' : null;
    }
    if (typeof stored === 'string' && known.has(stored)) return null;
    return values[0] ?? '';
  }
  const chosen = new Set<string>();
  if (Array.isArray(stored)) {
    for (const item of stored) {
      if (typeof item === 'string') chosen.add(item);
    }
  }
  const limit = maxSelected !== undefined && Number.isFinite(maxSelected)
    ? Math.max(0, Math.floor(maxSelected))
    : values.length;
  const next = values.filter((value) => chosen.has(value)).slice(0, limit);
  const unchanged = Array.isArray(stored)
    && next.length === stored.length
    && next.every((value, index) => stored[index] === value);
  return unchanged ? null : next;
}

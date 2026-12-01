import { generatedRowKey, generatedRowLocals, normalizeDynamicSelection, optionValues } from '../evaluation/choice-values';
import type { LocalBinding, LocalChoiceConstraint, LocalValue } from '../types';
import type { LocalExpression } from '../evaluation/expression/compile';
import type { TransformStage } from '../evaluation/expression/transform-budget';

/** Null means the source is unavailable. An empty list is a resolved domain. */
export function readChoiceDomain(
  constraint: LocalChoiceConstraint,
  environment: Record<string, LocalValue>,
  compile: (source: string) => LocalExpression | null,
  stage?: TransformStage,
): string[] | null {
  try {
    if (constraint.kind === 'options') {
      const expression = compile(constraint.source);
      return expression ? optionValues(expression.evaluate(environment, stage)) : null;
    }
    let common: readonly string[] | undefined = constraint.staticKeys[0];
    let valid = constraint.staticKeys.every(keys =>
      common && keys.length === common.length && keys.every((key, index) => key === common?.[index]));
    for (const source of constraint.sources) {
      const rows = compile(source.rows)?.evaluate(environment, stage);
      const key = compile(source.key);
      if (!rows || !key) return null;
      if (!Array.isArray(rows) || rows.length > source.maxRows) return [];
      const keys = new Set<string>();
      for (const [index, item] of rows.entries()) {
        const value = generatedRowKey(key.evaluate(
          generatedRowLocals(item, index, key.dependencies, name => environment[name]),
          stage,
        ));
        if (value === null || keys.has(value)) return [];
        keys.add(value);
      }
      const ordered = [...keys];
      if (common && (ordered.length !== common.length || ordered.some((value, index) => value !== common?.[index]))) {
        valid = false;
      }
      common ??= ordered;
    }
    return valid ? [...(common ?? [])] : [];
  } catch {
    return null;
  }
}

export function reconcileChoice(
  binding: LocalBinding,
  constraint: LocalChoiceConstraint,
  value: LocalValue,
  domain: readonly string[] | null,
  explicit: boolean,
): { ok: true; value: LocalValue } | { ok: false } {
  if (domain === null) {
    return explicit && value !== '' && (!Array.isArray(value) || value.length !== 0)
      ? { ok: false }
      : { ok: true, value };
  }
  if (!explicit && constraint.kind === 'options') {
    return { ok: true, value: normalizeDynamicSelection(domain, value, binding.type === 'array', binding.maxItems) ?? value };
  }
  if (binding.type === 'array') {
    const chosen = new Set<LocalValue>(Array.isArray(value) ? value : []);
    const ordered = domain.filter(item => chosen.has(item));
    if (explicit && ordered.length !== chosen.size) return { ok: false };
    return { ok: true, value: ordered.slice(0, binding.maxItems ?? ordered.length) };
  }
  const fallback = constraint.kind === 'rows' ? '' : domain[0] ?? '';
  if (typeof value === 'string' && (value === fallback || domain.includes(value))) return { ok: true, value };
  return explicit ? { ok: false } : { ok: true, value: fallback };
}

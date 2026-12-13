import { DEFAULT_LOCAL_DATA_TABLE_ROWS } from '../../../contracts/limits';
import { usesDynamicOptions, usesGeneratedChart, usesGeneratedSelection } from '../../../local/evaluation/choice-values';
import { orderComputations } from '../../../local/evaluation/computations';
import { compileExpression } from '../../../local/evaluation/expression/compile';
import type { LocalBinding, LocalChoiceConstraint, LocalNode } from '../../../local/types';
import type { CompileState } from './compiler-services';
import { fullInterpolation, meaningful } from './compiler-values';

/** Publish the domains and their order alongside the compiled bindings. */
export function collectChoiceConstraints(
  state: CompileState,
  bindings: Record<string, LocalBinding>,
  reject?: (node: LocalNode) => void,
): LocalChoiceConstraint[] {
  const entries = new Map(state.entries.map(entry => [entry.node.id, entry]));
  const constraints = new Map<string, { constraint: LocalChoiceConstraint; node: LocalNode }>();
  const graph: Record<string, { dependencies: readonly string[] }> = { ...state.computations };
  const dependencies = (source: string): readonly string[] => {
    try {
      return (state.semantic?.expression(source) ?? compileExpression(source)).dependencies;
    } catch {
      return []; // The expression validation pass reports the source error.
    }
  };
  for (const [binding, definition] of Object.entries(bindings)) {
    const sources: { rows: string; key: string; maxRows: number }[] = [];
    const staticKeys: string[][] = [];
    const reads = new Set<string>();
    let constraint: LocalChoiceConstraint | undefined;
    let owner: LocalNode | undefined;
    for (const id of definition.nodeIds) {
      const entry = entries.get(id);
      if (!entry) continue;
      const attrs = state.attrs.get(id) ?? {};
      const componentId = entry.definition?.id;
      if (usesDynamicOptions(entry.definition) && attrs.options) {
        const source = fullInterpolation(attrs.options.raw)?.expression;
        if (source) {
          constraint = { binding, kind: 'options', source };
          owner = entry.node;
          for (const name of dependencies(source)) reads.add(name);
        }
        break;
      }
      if (definition.family !== 'selection') continue;
      if (!usesGeneratedSelection(entry.definition, attrs.rows)) {
        const keys = state.selections.get(id);
        if (keys) staticKeys.push(keys.filter(key => key !== ''));
        continue;
      }
      if (!attrs.key || (componentId === 'reactive-md/data-table' && !attrs.bind && !attrs.initial)) continue;
      const rows = fullInterpolation(attrs.rows?.raw ?? '')?.expression;
      const keyColumn = usesGeneratedChart(entry.definition, attrs.rows)
        ? meaningful(entry.node.children).find(child =>
            state.attrs.get(child.id)?.label?.raw.trim() === attrs.key.raw.trim())
        : undefined;
      const key = fullInterpolation(keyColumn
        ? state.attrs.get(keyColumn.id)?.value?.raw ?? ''
        : attrs.key.raw)?.expression;
      if (!rows || !key) continue;
      owner ??= entry.node;
      const maxRows = attrs['max-rows']?.value;
      sources.push({ rows, key, maxRows: typeof maxRows === 'number' ? maxRows : DEFAULT_LOCAL_DATA_TABLE_ROWS });
      for (const name of dependencies(rows)) reads.add(name);
      for (const name of dependencies(key)) if (name !== 'item' && name !== 'index') reads.add(name);
    }
    if (sources.length) constraint = { binding, kind: 'rows', sources, staticKeys };
    if (!constraint || !owner) continue;
    constraints.set(binding, { constraint, node: owner });
    graph[binding] = { dependencies: [...reads] };
  }
  if (!constraints.size) return [];

  const { order, cyclic } = orderComputations(graph);
  for (const binding of cyclic) {
    const entry = constraints.get(binding);
    if (!entry) continue;
    if (reject) reject(entry.node);
    else state.report('local.dynamic-options', {
      key: 'local.dynamic-options.cycle', params: { binding },
    }, entry.node.range.start, entry.node.range.end);
  }
  return order.flatMap(name => {
    const entry = constraints.get(name);
    return entry ? [entry.constraint] : [];
  });
}

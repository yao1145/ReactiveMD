import { documentProjectionReader } from '../compiler/core/semantics/document-expressions';
import { fullInterpolation } from '../compiler/core/semantics/compiler-values';
import { collectNodeDependencies } from '../local/compilation/dependencies';
import { compileExpression } from '../local/evaluation/expression/compile';
import { datasetName } from '../local/evaluation/expression/internal-names';
import { inferAst } from '../local/evaluation/expression/inference';
import { orderComputations } from '../local/evaluation/computations';
import { decodedAttribute, readTagAt } from '../local/source/authoring-syntax';
import { walkLocalNodes } from '../local/source/source-context';
import type { LocalDocument, LocalValueKind } from '../local/types';
import type { AnyLocalDocumentExpressionContract } from '../sdk/document-expressions';
import type { LocalComponentDefinition } from '../sdk/types';

function equalReads(a: readonly string[] | null | undefined, b: readonly string[] | null): boolean {
  return a === b || (Array.isArray(a) && !!b && a.length === b.length && b.every((name, i) => a[i] === name));
}

/**
 * A checksum is not proof of a valid projection. Reproduce the substitutions
 * and read sets of a trusted artifact without reparsing the document. A miss
 * returns control to the authoritative source compiler.
 */
export function compatibleDocumentExpressions(
  doc: LocalDocument, contract?: AnyLocalDocumentExpressionContract, installed?: readonly LocalComponentDefinition[],
): boolean {
  const identity = doc.documentExpressions;
  if (identity === undefined && contract === undefined) return true;
  if (!contract || !identity || identity.protocol !== contract.protocol || identity.key !== contract.key || !doc.dependencies) return false;
  try {
    const replay = documentProjectionReader(contract);
    const computed = doc.computations ?? {};
    if (orderComputations(computed).cyclic.length) return false;
    const env: Record<string, LocalValueKind> = Object.create(null);
    for (const group of [doc.bindings, doc.externals ?? {}, computed]) {
      for (const [name, entry] of Object.entries(group)) env[name] = entry.type;
    }
    const check = (expression: string, value: string) => {
      const ast = replay(expression, value);
      if (ast) inferAst(ast, env);
      return !!ast;
    };
    const reads = collectNodeDependencies({ ...doc, dependencies: undefined }, installed);
    if (reads.size !== Object.keys(doc.dependencies).length) return false;
    for (const [id, expected] of reads) if (!equalReads(doc.dependencies[id], expected)) return false;
    for (const node of walkLocalNodes(doc.nodes)) {
      if (node.type !== 'interpolation') continue;
      const value = node.value ?? '';
      const authored = doc.source.slice(node.range.start + 2, node.range.end - 2).trim();
      check(authored, value);
      if (compileExpression(value).dependencies.some(name => !Object.hasOwn(env, name))) return false;
    }
    for (const entry of Object.values(computed)) {
      if (!entry.source) {
        if (datasetName(entry.name) === undefined) return false;
        continue;
      }
      const compiled = compileExpression(entry.source);
      if (!equalReads(entry.dependencies, compiled.dependencies)
        || compiled.dependencies.some(name => !Object.hasOwn(env, name)
          || (entry.kind === 'const' && computed[name]?.kind !== 'const'))) return false;
      const range = readTagAt(doc.source, entry.range.start)?.attrs.find(attr => attr.name === 'value')?.valueRange;
      const full = range && fullInterpolation(decodedAttribute(doc.source, range).text);
      if (full && check(full.expression, entry.source)) {
        if (entry.type !== 'number') return false;
        if (entry.kind === 'const') {
          const inputs = Object.fromEntries(compiled.dependencies.map(name => [name, computed[name].value!]));
          if (!Object.is(compiled.evaluate(inputs), entry.value)) return false;
        }
      }
    }
    return true;
  } catch { return false; }
}

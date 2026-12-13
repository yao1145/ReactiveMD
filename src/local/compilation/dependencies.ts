import { publishDependencyIndex } from '../../compiler/core/publication/dependency-index';
import type { LocalDocument, LocalNode, LocalRuntime } from '../types';
import { MAX_LOCAL_STRING_LENGTH } from '../../contracts/limits';
import { localKey } from '../types';
import { compileExpression, templateDependencies } from '../evaluation/expression/compile';
import { isMacroArgument, MACRO_SYMBOL_PREFIX } from '../evaluation/expression/internal-names';
import { compileLatex } from '../evaluation/math/latex';
import {
  kernelRules,
  type KernelComponentSchema,
  type KernelRule,
} from '../../contracts/component-kernel';
import { kernelDocumentMetadata } from '../configuration/kernel-value-rules';
import {walkLocalNodes} from '../source/source-context';
import type { LocalComponentDefinition } from '../../sdk/types';
import type { LocalCompilerSemanticService } from '../../compiler/core/semantics/compiler-services';

type DependencySemanticReaders = Pick<LocalCompilerSemanticService, 'expression' | 'latex'>;

/**
 * Binding keys a node subtree reads. `null` marks nodes whose reads cannot be
 * decided statically; their memo boundary must re-render on every revision.
 */
export type NodeDependencies = readonly string[] | null;
export type DependencyIndex = ReadonlyMap<string, NodeDependencies>;

/**
 * Wildcard index used when no analysis is available: a missing entry means the
 * node reads cannot be decided, so it must re-render on every revision.
 */
export const EMPTY_DEPENDENCY_INDEX: DependencyIndex = new Map();

/**
 * Dependency analysis reads only public document metadata. Compiled documents
 * carry kernel metadata; hand-built documents resolve their component rules
 * from the semantics supplied by the caller (or the ones recorded on the
 * document), never from an implicit default preset.
 */

const dependencyIndexCache = new WeakMap<LocalDocument, {
  readonly definitions: readonly LocalComponentDefinition[] | undefined;
  readonly index: DependencyIndex;
}>();

const subtreeResetCache = new WeakMap<LocalRuntime, {
  revision: number;
  tokens: ReadonlyMap<string, number>;
}>();

/**
 * Memo boundaries must observe resets anywhere below them. Keep these sums
 * separate from runtime.resetToken: a descendant reset must not reset the
 * ancestor's own UI state. One traversal per revision also keeps nested block
 * rendering from repeatedly walking the same subtrees.
 */
export function collectSubtreeResetTokens(runtime: LocalRuntime): ReadonlyMap<string, number> {
  const revision = runtime.snapshot().revision;
  const cached = subtreeResetCache.get(runtime);
  if (cached?.revision === revision) return cached.tokens;

  const tokens = new Map<string, number>();
  const values=new WeakMap<LocalNode,number>();
  for(const node of walkLocalNodes(runtime.document.nodes,true)){
    let token = runtime.resetToken(node);
    for (const child of node.children ?? []) token += values.get(child)!;
    tokens.set(node.id, token);
    values.set(node,token);
  }
  subtreeResetCache.set(runtime, { revision, tokens });
  return tokens;
}

function addAll(target: Set<string>, values: readonly string[]): void {
  for (const value of values) target.add(value);
}

function unionDependencies(target: Set<string> | undefined, source: readonly string[]): Set<string> | undefined {
  if (source.length === 0) return target;
  const union = target ?? new Set<string>();
  addAll(union, source);
  return union;
}

const NO_DEPENDENCIES: readonly string[] = Object.freeze([]);

/**
 * Collects, for every node, the union of binding keys read by the node and its
 * descendants. `null` marks a subtree whose reads cannot be decided statically
 * (own analysis failure or any undecidable descendant).
 */
export function collectNodeDependencies(
  document: LocalDocument,
  installed?: readonly LocalComponentDefinition[],
  semantic?: DependencySemanticReaders,
): DependencyIndex {
  const cached = dependencyIndexCache.get(document);
  if (cached !== undefined && cached.definitions === installed) return cached.index;

  const persisted = document.dependencies;
  const index = new Map<string, NodeDependencies>(persisted === undefined ? undefined : Object.entries(persisted));
  if (persisted === undefined) {
    walkNodeDependencies(document, installed, semantic, (id, dependencies) => index.set(id, dependencies));
  }
  dependencyIndexCache.set(document, { definitions: installed, index });
  return index;
}

function walkNodeDependencies(
  document: LocalDocument,
  installed: readonly LocalComponentDefinition[] | undefined,
  semantic: DependencySemanticReaders | undefined,
  emit: (id: string, dependencies: NodeDependencies) => void,
  checkpoint?: { postorder: readonly LocalNode[]; record: Record<string, NodeDependencies> },
): void {
  const readExpression = semantic === undefined ? compileExpression : semantic.expression.bind(semantic);
  const readLatex = semantic === undefined ? compileLatex : semantic.latex.bind(semantic);
  const definitions = installed
    ?? (Array.isArray(document.componentDefinitions) ? document.componentDefinitions : []);

  const kernelMetadata = kernelDocumentMetadata(document);
  const bindingByNode = new Map<string, string[]>();
  const nodesWithBinding = new Set<string>();
  for (const [key, binding] of Object.entries(document.bindings)) {
    for (const id of binding.nodeIds) nodesWithBinding.add(id);
    if (key.startsWith('@') && !key.startsWith(MACRO_SYMBOL_PREFIX)) continue;
    for (const id of binding.nodeIds) {
      const list = bindingByNode.get(id) ?? [];
      list.push(key);
      bindingByNode.set(id, list);
    }
  }
  const selfRead = (node: LocalNode): string[] => bindingByNode.get(node.id) ?? [localKey(node)];
  const addSlots = (target: Set<string> | undefined, node: LocalNode): Set<string> | undefined => {
    const slots = document.bindingSlots?.[node.id];
    if (slots === undefined) return target;
    target ??= new Set<string>();
    // Multi-slot controls also expose the compiler-generated anonymous key.
    target.add(localKey(node));
    for (const key of Object.values(slots)) target.add(key);
    return target;
  };

  // A checkpoint publishes unique node ids in postorder. Its output already
  // stores every child's dependencies, so don't allocate a second index.
  const values = checkpoint ? undefined : new WeakMap<LocalNode, NodeDependencies>();
  for (const node of checkpoint?.postorder ?? walkLocalNodes(document.nodes, true)) {
    if (!node.children?.length && node.attrs === undefined && node.name === undefined
      && node.type !== 'interpolation' && node.type !== 'math') {
      emit(node.id, NO_DEPENDENCIES);
      values?.set(node, NO_DEPENDENCIES);
      continue;
    }
    let dependencies: Set<string> | undefined;
    let undecidable = false;

    // Text interpolations are parsed into `interpolation` child nodes, so
    // attributes are the remaining template site. Any malformed template makes
    // the whole node undecidable.
    if (node.attrs !== undefined && !node.literalAttributes) {
      for (const name in node.attrs) {
        if (!Object.hasOwn(node.attrs, name) || node.macroLiteralAttrs?.includes(name)) continue;
        const value = node.attrs[name];
        // Keep the template budget and malformed-input checks even for
        // hand-built documents. No template means no dependency collection.
        if (typeof value === 'string' && value.length <= MAX_LOCAL_STRING_LENGTH && !value.includes('{{')) continue;
        try {
          dependencies = unionDependencies(dependencies, templateDependencies(value, readExpression));
        } catch {
          undecidable = true;
          break;
        }
      }
    }

    if (!undecidable) {
      if (node.type === 'interpolation') {
        try {
          dependencies = unionDependencies(dependencies, readExpression(node.value ?? '').dependencies);
        } catch {
          undecidable = true;
        }
      } else if (node.type === 'math') {
        try {
          const reads = readLatex(node.value ?? '').dependencies;
          dependencies = unionDependencies(dependencies, reads.map(name => node.macroMathScope?.[name] ?? name));
        } catch {
          undecidable = true;
        }
      } else if (node.name !== undefined) {
        if (kernelMetadata) {
          // Compiled documents publish their display-read capabilities.
          const rules = kernelMetadata.dependencyRules?.[node.id];
          if (rules?.selfBinding) {
            const attribute = rules.selfBinding.attribute;
            const present = rules.selfBinding.mode === 'always'
              || (attribute !== undefined && (node.attrs?.[attribute] ?? '').trim() !== '');
            if (present) dependencies = unionDependencies(dependencies, selfRead(node));
          }
          if (rules?.inlineMathReads) {
            for (const child of node.children ?? []) {
              if (child.type !== 'inlineMath') continue;
              const source = (child.value ?? '').trim();
              if (!/^y\s*=/u.test(source)) continue;
              try {
                dependencies = unionDependencies(dependencies, readLatex(source).dependencies);
              } catch {
                // The renderer shows the same formula failure without state.
              }
            }
          }
          if (!rules) {
            // Ordinary controls display their own value; static containers do
            // not own a binding and therefore read nothing. Multi-slot
            // controls also expose their anonymous key.
            const slots = document.bindingSlots?.[node.id];
            if (slots !== undefined) (dependencies ??= new Set<string>()).add(localKey(node));
            if (nodesWithBinding.has(node.id)) dependencies = unionDependencies(dependencies, selfRead(node));
            dependencies = addSlots(dependencies, node);
          }
        } else {
          // Hand-built document without kernel metadata: resolve the rule set
          // from the semantics this compilation was given.
          const definition = node.name ? definitions.find(definition => definition.name === node.name) : undefined;
          const rules = definition ? kernelRules(definition as unknown as KernelComponentSchema) : [];
          const self = rules.find((rule): rule is Extract<KernelRule, { kind: 'self-binding-read' }> => rule.kind === 'self-binding-read');
          const inlineMath = rules.some((rule) => rule.kind === 'inline-math-reads');
          if (self) {
            const present = self.mode === 'always'
              || (self.attribute !== undefined && (node.attrs?.[self.attribute] ?? '').trim() !== '');
            if (present) dependencies = unionDependencies(dependencies, selfRead(node));
          } else if (!inlineMath && nodesWithBinding.has(node.id)) {
            dependencies = unionDependencies(dependencies, selfRead(node));
          }
          if (inlineMath) {
            for (const child of node.children ?? []) {
              if (child.type !== 'inlineMath') continue;
              const source = (child.value ?? '').trim();
              if (!/^y\s*=/u.test(source)) continue;
              try {
                dependencies = unionDependencies(dependencies, readLatex(source).dependencies);
              } catch {
                // The renderer shows the same formula failure without state.
              }
            }
          }
          dependencies = addSlots(dependencies, node);
        }
      }
    }

    let descendantUndecidable = false;
    for (const child of node.children ?? []) {
      const childDependencies = checkpoint ? checkpoint.record[child.id] : values!.get(child)!;
      if (childDependencies === null) descendantUndecidable = true;
      else dependencies = unionDependencies(dependencies, childDependencies);
    }

    // Lazy parameters have no snapshot value. Track the values that feed
    // their argument plans, including forwarded parameters in parent scopes.
    let entry: NodeDependencies = null;
    if (!undecidable && !descendantUndecidable) {
      if (dependencies === undefined) {
        entry = NO_DEPENDENCIES;
      } else {
        // Set iteration visits dependencies appended by forwarded arguments
        // and terminates even when an argument is encountered more than once.
        const names: string[] = [];
        for (const key of dependencies) {
          if (isMacroArgument(key)) addAll(dependencies, document.computations?.[key]?.dependencies ?? NO_DEPENDENCIES);
          else names.push(key);
        }
        entry = names;
      }
    }
    emit(node.id, entry);
    values?.set(node, entry);
  }
}

/**
 * Persists the dependency index on the document so compiled documents carry
 * the analysis as data. Documents built by hand keep working: the renderer
 * falls back to running the same analysis on first use.
 */
export function attachNodeDependencies(
  document: LocalDocument,
  installed?: readonly LocalComponentDefinition[],
  semantic?: DependencySemanticReaders,
  syntaxPostorder?: readonly LocalNode[],
  publishPlain = false,
): void {
  if (document.dependencies !== undefined) return;
  const record: Record<string, NodeDependencies> = Object.create(null);
  const write = (id: string, dependencies: NodeDependencies): void => {
    record[id] = dependencies === null ? null
      : dependencies.length === 0 ? NO_DEPENDENCIES : Object.freeze(dependencies);
  };
  const cached = dependencyIndexCache.get(document);
  if (cached !== undefined && cached.definitions === installed) {
    for (const [id, dependencies] of cached.index) {
      write(id, dependencies?.length ? [...dependencies] : dependencies);
    }
  } else {
    const checkpoint = syntaxPostorder && { postorder: syntaxPostorder, record };
    walkNodeDependencies(document, installed, semantic, write, checkpoint);
  }
  // Keep inherited keys out of the writer. Every value is now null or a
  // frozen string array, so publication needs neither a deep copy nor a
  // second pass to change thousands of dictionary entries.
  document.dependencies = syntaxPostorder || publishPlain ? publishDependencyIndex(record) : Object.freeze(record);
}

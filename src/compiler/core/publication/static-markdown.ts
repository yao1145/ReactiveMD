import { LOCAL_SYNTAX_VERSION, type LocalCompileResult, type LocalDocument } from '../../../local/types';
import { publishDependencyIndex } from './dependency-index';
import { shiftNodes } from '../incremental/prose-edit';
import { inheritStaticBlock } from '../../../local/compilation/static-block-identity';
import { locateSequence } from '../syntax/sequence';
import { lowerSyntax } from '../syntax/syntax';
import type { SyntaxRevision } from '../incremental/revision';
import { inheritPresentationRevision, markPresentationRevision } from '../../../local/compilation/presentation-revision';

type Success = Extract<LocalCompileResult, { ok: true }>;

function firstRootAt(roots: LocalDocument['nodes'], offset: number): number {
  let lo = 0, hi = roots.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (roots[mid].range.start < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const empty = Object.freeze([]);
const emptyValueRules = Object.freeze({});

/** Publish Markdown with zero semantic sites. Only the internal read-only session shares mutable-shaped nodes. */
export class StaticMarkdownPublisher {
  private nodeCount = -1;
  private readonly snapshots = new WeakMap<SyntaxRevision, Success>();
  private dependencies: NonNullable<LocalDocument['dependencies']> = emptyValueRules;

  constructor(private readonly componentConfigKey: string | undefined) {}

  compile(source: string, revision: SyntaxRevision, shared: boolean, previous?: SyntaxRevision): Success {
    const known = shared && this.snapshots.get(revision);
    if (known) return known;
    const { tree, syntaxNodes } = revision;
    const before = shared && previous && this.snapshots.get(previous);
    let nodes: LocalDocument['nodes'];
    if (before && previous) {
      const old = before.document;
      const delta = source.length - old.source.length;
      const { reparsedFrom: from, reparsedTo: to } = revision.work;
      const prefix = firstRootAt(old.nodes, from);
      // Unchanged syntax after the reparse seam keeps its postorder IDs if
      // the replacement span has the same node count. Rebase only its ranges.
      const reuseTail = syntaxNodes === previous.syntaxNodes;
      const suffix = reuseTail ? firstRootAt(old.nodes, to - delta) : old.nodes.length;
      const first = locateSequence(tree, from);
      const middle = first ? lowerSyntax(tree, false, {
        firstSpan: first.index, from, to: reuseTail ? to : source.length,
        firstId: prefix ? Number(old.nodes[prefix - 1].id.slice('local-'.length)) + 1 : 0,
      }, true) : [];
      const tail = old.nodes.slice(suffix);
      if (delta && tail.length) shiftNodes(tail, 0, delta, inheritStaticBlock);
      nodes = old.nodes.slice(0, prefix).concat(middle, tail);
    } else {
      nodes = lowerSyntax(tree, false, undefined, shared);
    }
    const result = this.publish(source, nodes, syntaxNodes);
    if (shared) {
      // A static document has no runtime slots. With the same canonical ID set,
      // the runtime can adopt new node values without reconstructing its state.
      if (before && previous && previous.syntaxNodes === syntaxNodes) {
        inheritPresentationRevision(before.document, result.document);
      } else {
        markPresentationRevision(result.document, false);
      }
      this.snapshots.set(revision, result);
    }
    return result;
  }

  publish(source: string, nodes: LocalDocument['nodes'], syntaxNodes: number): Success {
    if (syntaxNodes !== this.nodeCount) {
      const dependencies: Record<string, readonly string[]> = {};
      for (let index = 0; index < syntaxNodes; index++) dependencies['local-' + index] = empty;
      this.dependencies = publishDependencyIndex(dependencies);
      this.nodeCount = syntaxNodes;
    }
    return {
      ok: true,
      document: {
        syntax: 'local',
        source,
        ...(this.componentConfigKey === undefined ? {} : { componentConfigKey: this.componentConfigKey }),
        syntaxVersion: LOCAL_SYNTAX_VERSION,
        nodes,
        usedComponents: empty,
        initialState: {},
        bindings: {},
        theme: 'default',
        kernel: { valueRules: emptyValueRules, slotRelations: empty, retentionExclusions: empty },
        dependencies: this.dependencies,
        requiresRuntime: false,
      },
      diagnostics: [],
    };
  }
}

import { LOCAL_SYNTAX_VERSION, type LocalCompileResult, type LocalDocument } from '../types';
import type { Sequence } from './sequence';
import { lowerSyntax, type GreenBlock } from './syntax';

const empty = Object.freeze([]);
const emptyValueRules = Object.freeze({});

/** Publish Markdown with zero semantic sites. The only revision-wide product
 * is the immutable dependency record for the canonical postorder IDs. */
export class StaticMarkdownPublisher {
  private nodeCount = -1;
  private dependencies: NonNullable<LocalDocument['dependencies']> = emptyValueRules;

  constructor(private readonly componentConfigKey: string | undefined) {}

  compile(source: string, syntax: Sequence<GreenBlock>, syntaxNodes: number): LocalCompileResult {
    if (syntaxNodes !== this.nodeCount) {
      const dependencies: Record<string, readonly string[]> = {};
      for (let index = 0; index < syntaxNodes; index++) dependencies['local-' + index] = empty;
      this.dependencies = Object.freeze(dependencies);
      this.nodeCount = syntaxNodes;
    }
    return {
      ok: true,
      document: {
        syntax: 'local',
        source,
        ...(this.componentConfigKey === undefined ? {} : { componentConfigKey: this.componentConfigKey }),
        syntaxVersion: LOCAL_SYNTAX_VERSION,
        nodes: lowerSyntax(syntax, false),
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

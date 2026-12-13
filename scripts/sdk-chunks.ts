import { normalizePath } from 'vite';

// From leaf services to assemblies. Each seed also captures imports not
// assigned to a higher-priority group. Keep the embedded binary separate
// from the JS backend and host-Wasm entry, and the optional HTML/math stack
// out of the minimal compiler. Every module still has one ESM identity.
const domains: Record<string, readonly string[]> = {
  backend: ['local/compilation/backend'],
  base: ['contracts/limits', 'sdk/version', 'local/types', 'local/observability-core', 'local/source/source-change'],
  contracts: [
    'contracts/component-kernel', 'contracts/html-names', 'contracts/color-values',
    'contracts/expression-vocabulary', 'contracts/schema-core',
  ],
  manifest: ['sdk/manifest', 'sdk/preset-core', 'sdk/default-identity'],
  schema: ['sdk/assembly', 'sdk/document-expressions', 'sdk/config-validation', 'sdk/registry-core', 'sdk/props'],
  defaults: ['presets/default'],
  diagnostics: [
    'local/source/source-context', 'local/observability-messages', 'local/configuration/diagnostic-messages',
    'themes/document-theme', 'local/evaluation/choice-values', 'local/evaluation/expression/internal-names',
    'local/parsing/conditional-branches',
  ],
  assembly: ['assemblies/default-config', 'assemblies/default-registry'],
  publication: [
    'compiler/core/publication/compiled-data', 'local/compilation/dependencies', 'local/compilation/runtime-requirement',
    'local/compilation/control-revision', 'local/compilation/presentation-revision', 'local/compilation/static-block-identity',
    'local/css/author-css', 'local/configuration/capability-policy', 'local/html/html-table-names', 'local/html/html-details',
    'local/parsing/footnotes', 'local/parsing/heading-anchors', 'local/evaluation/expression/compile',
    'local/evaluation/math/latex', 'local/evaluation/computations', 'local/evaluation/validation',
  ],
  rich: ['local/html/html', 'local/evaluation/math/display'],
  commonmark: ['compiler/core/semantics/compiler-core'],
  planning: ['local/parsing/parser-standard'],
  parser: ['local/parsing/parser', 'compiler/core/semantics/document-compile'],
  wasm: ['compiler/frontends/wasm/wasm'],
  session: ['compiler/frontends/javascript/compile-session'],
  frontend: ['compiler/dispatch/wasm-session'],
  dispatch: ['local/compilation/dispatch', 'assemblies/compile-cache-key'],
  digest: ['runtime-services/identity'],
  host: ['runtime-services/runtime', 'runtime-services/network'],
  identity: ['runtime-services/component-identity'],
  runtime: ['local/runtime/runtime', 'local/evaluation/math/sample'],
};

export const sdkChunkGroups = Object.entries(domains).map(([name, modules], i) => {
  const seeds = new Set(modules.map(module => module + '.ts'));
  return {
    name: 'rmd-' + name,
    priority: Object.keys(domains).length - i,
    test(id: string) {
      const path = normalizePath(id);
      // Both HTML and Markdown depend on this small utility. Assign it before
      // the larger parsers so a utility import cannot pull in the whole parser.
      if (path.includes('/node_modules/')) return name === 'publication' && path.includes('/node_modules/devlop/');
      const at = path.lastIndexOf('/src/');
      return at >= 0 && seeds.has(path.slice(at + 5));
    },
  };
});

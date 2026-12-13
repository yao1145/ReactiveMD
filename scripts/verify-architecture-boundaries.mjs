import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleDependencies } from './module-specifiers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

async function filesUnder(relativeRoot) {
  const pending = [path.join(root, relativeRoot)];
  const files = [];
  while (pending.length) {
    const current = pending.pop();
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(file);
    }
  }
  return files;
}

/**
 * Allowed outgoing directories per layer. Anything not listed is a violation,
 * so a new import fails the check instead of silently widening the graph.
 *
 * The layering is contracts -> sdk -> local/compiler -> assemblies -> presets ->
 * components -> react. A layer may only reference itself and the layers left of
 * it, with the documented exceptions in `files` below.
 */
const rules = [
  {
    root: 'src/contracts',
    label: 'shared contracts',
    allow: [],
  },
  {
    root: 'src/sdk',
    label: 'SDK',
    allow: ['contracts', 'themes', 'assemblies'],
    // The compatibility facades are the only SDK files allowed to reach the
    // default assembly; every other SDK module stays pure.
    files: { assemblies: ['src/sdk/config.ts', 'src/sdk/registry.ts'] },
  },
  {
    root: 'src/local',
    label: 'local core',
    allow: ['(root)', 'contracts', 'sdk', 'themes', 'runtime-services', 'presets', 'assemblies', 'compiler'],
    // The language core owns no default preset. Only these files read the
    // default assembly, and only to revalidate options or resolve the public
    // default manifests; every other local module stays assembly-free.
    files: {
      compiler: [
        'src/local/index.ts',
        'src/local/compilation/compiler.ts',
        'src/local/compilation/dependencies.ts',
        'src/local/compilation/dispatch.ts',
        'src/local/evaluation/computations.ts',
        'src/local/parsing/parser.ts',
        'src/local/runtime/runtime-pool.ts',
        'src/local/source/authoring.ts',
        'src/local/transport/worker-pool.ts',
      ],
      assemblies: [
        'src/local/index.ts',
        'src/local/configuration/portable-options.ts',
        'src/local/parsing/parse-session.ts',
        'src/local/parsing/parser.ts',
        'src/local/runtime/retention.ts',
        'src/local/runtime/runtime-values.ts',
        'src/local/source/authoring.ts',
      ],
    },
  },
  {
    root: 'src/compiler',
    label: 'compiler',
    allow: ['(root)', 'local', 'contracts', 'sdk', 'assemblies', 'presets'],
    files: {
      '(root)': ['src/compiler/transport/worker-handler.ts'],
      assemblies: [
        'src/compiler/session.ts',
        'src/compiler/core/session/compiler.ts',
        'src/compiler/core/session/compile-session.ts',
        'src/compiler/core/semantics/document-compile.ts',
        'src/compiler/transport/worker-job.ts',
      ],
      presets: ['src/compiler/standard.ts'],
    },
  },
  {
    root: 'src/presets',
    label: 'preset definitions',
    allow: ['contracts', 'sdk'],
  },
  {
    root: 'src/assemblies',
    label: 'default assemblies',
    allow: ['contracts', 'sdk', 'local', 'presets'],
  },
  {
    root: 'src/runtime-services',
    label: 'runtime services',
    allow: ['contracts', 'sdk', 'local'],
  },
  {
    root: 'src/themes',
    label: 'themes',
    allow: ['contracts', 'sdk', 'local'],
  },
  {
    root: 'src/components',
    label: 'builtin components',
    allow: ['contracts', 'sdk', 'local', 'presets', 'react', 'runtime-services'],
  },
  {
    root: 'src/react',
    label: 'React layer',
    allow: [
      'contracts', 'sdk', 'local', 'assemblies', 'presets',
      'components', 'runtime-services', 'themes', 'export', '(root)',
    ],
  },
];

/** `src/local/...` -> `local`; a file directly in `src/` -> `(root)`. */
function layerOf(absolutePath) {
  const relative = path.relative(root, absolutePath).replaceAll('\\', '/');
  const parts = relative.split('/');
  return parts.length > 2 ? parts[1] : '(root)';
}

// Follow re-exports and type-only imports as well: a facade must not hide
// a dependency from shared semantics back to a frontend or the dispatcher.
const graph = new Map();
const legacyCompiler = /^src\/local\/compiler-v[23](?:\/|$)/;
for (const rule of rules) {
  for (const file of await filesUnder(rule.root)) {
    const source = await readFile(file, 'utf8');
    const relativeFile = path.relative(root, file).replaceAll('\\', '/');
    assert.ok(!legacyCompiler.test(relativeFile), 'Retired compiler namespace: ' + relativeFile);
    const imports = [];
    graph.set(relativeFile, imports);
    for (const dependency of moduleDependencies(source, path.basename(file))) {
      if (!dependency.specifier.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), dependency.specifier);
      const module = path.relative(root, target).replaceAll('\\', '/');
      assert.ok(!legacyCompiler.test(module), relativeFile + ' imports retired namespace: ' + module);
      imports.push(module);
      const targetLayer = layerOf(target);
      if (targetLayer === rule.root.split('/')[1]) continue;
      const where = `${rule.label} boundary violation in ${relativeFile} -> ${dependency.specifier}`;
      assert.ok(
        rule.allow.includes(targetLayer),
        `${where} (${targetLayer} is not an allowed layer)`,
      );
      const pinned = rule.files?.[targetLayer];
      if (pinned) {
        assert.ok(
          pinned.includes(relativeFile),
          `${where} (only ${pinned.join(', ')} may import ${targetLayer})`,
        );
      }
    }
  }
}

function verifyCompilerLayer(layer, allowed) {
  const pending = [...graph.keys()].filter(file => file.startsWith('src/compiler/' + layer + '/'));
  assert.ok(pending.length > 0, 'Missing compiler layer ' + layer);
  const visited = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    for (const target of graph.get(file) ?? []) {
      if (target.startsWith('src/compiler/')) {
        assert.ok(allowed.some(name => target.startsWith('src/compiler/' + name + '/')),
          'Compiler ' + layer + ' cannot reach ' + target + ' via ' + file);
      }
      const base = target.replace(/\.js$/, '');
      const resolved = [base, base + '.ts', base + '.tsx', base + '/index.ts', base + '/index.tsx']
        .find(candidate => graph.has(candidate));
      if (resolved) pending.push(resolved);
    }
  }
}

verifyCompilerLayer('core', ['core']);
verifyCompilerLayer('frontends/javascript', ['core', 'frontends/javascript']);
verifyCompilerLayer('frontends/wasm', ['core', 'frontends/wasm']);
verifyCompilerLayer('dispatch', ['core', 'frontends', 'dispatch']);

console.log('Architecture dependency boundaries are valid.');

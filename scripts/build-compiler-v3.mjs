import assert from 'node:assert/strict';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = new URL('../', import.meta.url);
const out = new URL('artifacts/compiler-v3/', root);
const binary = 'compiler-v3/target/wasm32-unknown-unknown/release/reactive_md_compiler_v3.wasm';
// Updating the distributable is explicit. A checkout using only npm never
// has to download Rust or mutate a tracked binary as part of its build.
if (process.argv.includes('--update-prebuilt')) {
  await copyFile(new URL(binary, root), new URL('compiler-v3/prebuilt.wasm', root));
  await import('./verify-compiler-v3-artifact.mjs');
}
// The browser export uses document.createElement, unavailable in workers.
const resolve = { alias: { 'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')) } };

// Keep the independent JavaScript oracle out of the default dispatcher.
await build({
  root: fileURLToPath(root),
  configFile: false,
  publicDir: false,
  resolve,
  build: {
    outDir: fileURLToPath(out),
    lib: {
      entry: {
        'compiler-v3': fileURLToPath(new URL('src/compiler/frontends/wasm/index.ts', root)),
        'compiler-v2': fileURLToPath(new URL('src/compiler/frontends/javascript/compile-session.ts', root)),
        'metadata': fileURLToPath(new URL('src/compiler/frontends/wasm/metadata.ts', root)),
        'assembly': fileURLToPath(new URL('src/assemblies/default-options.ts', root)),
      },
      formats: ['es'],
      fileName: (_format, name) => name + '.js',
    },
  },
});
await copyFile(new URL(binary, root), new URL('compiler-v3.wasm', out));
// This standalone test worker uses the fresh Rust build rather than the checked-in binary.
await build({
  configFile: false,
  publicDir: false,
  resolve,
  define: { __RMD_V3_WASM__: JSON.stringify(await readFile(new URL(binary, root), 'base64')) },
  build: {
    emptyOutDir: false,
    outDir: fileURLToPath(out),
    lib: {
      entry: fileURLToPath(new URL('src/compiler/v3-worker.ts', root)),
      formats: ['es'],
      fileName: () => 'compiler-v3-worker.js',
    },
  },
});
// Resolve and validate the preset once, before the cold compiler is built.
// Keep registry metadata out of the static Markdown entry. The dynamic
// semantic chunk restores the same maps without loading the SDK installer.
const { readLocalCompileOptions } = await import(new URL('assembly.js', out));
const defaults = readLocalCompileOptions();
if (!defaults.ok) throw new Error(defaults.message);
const {
  componentByName, schemaByName, capabilities, embedding, hostByName, sdkByName,
  defaultComponentNames, unmountedLeafNames, externalComponentNames, legacyHostNames, ...data
} = defaults;
assert.deepStrictEqual(componentByName, new Map(data.registry.map(item => [item.name, item])));
assert.deepStrictEqual(defaultComponentNames, new Set(componentByName.keys()));
for (const set of [hostByName, sdkByName, unmountedLeafNames, externalComponentNames, legacyHostNames]) {
  assert.equal(set.size, 0, 'An extended assembly needs the ordinary session entry');
}
const tools = await import(new URL('metadata.js', out));
// Keep every public capability and authoring field. Only omit normalized
// fields whose serialized value is already in the corresponding manifest.
function overrides(source, base) {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) =>
    JSON.stringify(value) !== JSON.stringify(base[key])));
}
const packed = [...schemaByName].map(([name, schema]) => {
  const manifest = componentByName.get(name);
  if (!manifest) return [name, schema];
  const fields = overrides(schema, manifest);
  if (fields.props) fields.props = overrides(schema.props, manifest.props);
  return [name, fields];
});
const payload = JSON.stringify({ ...data, schemas: packed });
const { schemas, ...roundTrip } = JSON.parse(payload);
assert.deepStrictEqual(roundTrip, data);
const expanded = tools.expandSchemas(schemas, new Map(roundTrip.registry.map(item => [item.name, item])));
assert.deepStrictEqual(expanded, schemaByName);
assert.equal(JSON.stringify([...expanded]), JSON.stringify([...schemaByName]), 'Schema key order changed');
const profile = { reserved: [...new Set([...tools.RESERVED_NAMES, ...tools.EXTRA_RESERVED])],
  valueRules: {}, dependencyRules: {} };
for (const [name, schema] of schemaByName) {
  const values = tools.kernelValueRules(schema);
  if (values.length) profile.valueRules[name] = values;
  const self = schema.rules.find(rule => rule.kind === 'self-binding-read');
  const inline = schema.rules.some(rule => rule.kind === 'inline-math-reads');
  if (self || inline) profile.dependencyRules[name] = {
    ...(self && { selfBinding: { mode: self.mode, ...(self.attribute && { attribute: self.attribute }) } }),
    ...(inline && { inlineMathReads: true }),
  };
}
const entry = new URL('cold-entry.js', out);
await writeFile(entry, [
  "import { coldCompiler } from '../../src/compiler/frontends/wasm/cold.ts';",
  'export const compileColdV3 = coldCompiler(' + JSON.stringify(defaults.componentConfigKey)
    + ', ' + JSON.stringify(Object.keys(capabilities).sort()) + ');',
  '',
].join('\n'));

// Independent graphs keep the one-shot projection in one module, including
// the default metadata. Simple controls do not load the general semantic
// engine; the latter still imports the original KaTeX inspector on demand.
const macroInput = JSON.stringify({
  registry: defaults.componentConfigKey, host: defaults.hostComponents, html: defaults.html,
  embedding: defaults.embedding, markdownBreaks: defaults.markdownBreaks,
  parser: Object.keys(capabilities).sort(),
});
const deferred = fileURLToPath(new URL('src/compiler/frontends/wasm/deferred.ts', root)).replaceAll('\\', '/');
await build({
  configFile: false,
  publicDir: false,
  define: {
    __RMD_V3_SDK_LIMIT__: JSON.stringify(tools.MAX_LOCAL_SDK_COMPONENTS),
    __RMD_V3_MACRO_INPUT__: JSON.stringify(macroInput),
    __RMD_V3_MACRO_KEY__: JSON.stringify(tools.sha256Utf16(macroInput)),
  },
  plugins: [{
    name: 'v3-deferred-validation',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!importer || !/\/src\/(?:local|compiler)\//.test(importer) || importer.endsWith('/frontends/wasm/deferred.ts')) return;
      if (importer.endsWith('/core/semantics/compiler-pipeline.ts') &&
        ['./compiler-macros', './compiler-capabilities', './compiler-structure'].includes(id)) {
        return deferred.replace('deferred.ts', 'macro-phase.ts');
      }
      if (id.endsWith('/parsing/heading-anchors') && importer.endsWith('/core/semantics/compiler-expressions.ts')) {
        return deferred.replace('deferred.ts', 'navigation.ts');
      }
      if (id.endsWith('/configuration/diagnostics')) return deferred;
      if (id.endsWith('/contracts/sha256-utf16') && importer.endsWith('/core/semantics/compiler-pipeline.ts')) return deferred;
      if (id.endsWith('/sdk/manifest') && (importer.endsWith('/core/semantics/compiler-structure.ts')
        || importer.endsWith('/compilation/runtime-requirement.ts'))) return deferred;
    },
  }],
  build: {
    emptyOutDir: false,
    outDir: fileURLToPath(out),
    // Keep the small bridge shared with the optional catalogs in one
    // file, rather than resolving a chain of tiny imports at startup.
    rolldownOptions: { output: { codeSplitting: { groups: [{
      name: 'validation-bridge',
      test: /\/(?:source\/source-context|frontends\/wasm\/deferred|contracts\/limits)\.ts$/,
    }] } } },
    lib: { entry: fileURLToPath(new URL('src/compiler/frontends/wasm/semantics.ts', root)),
      formats: ['es'], fileName: () => 'compiler-v3-semantics.js' },
  },
});
await build({
  configFile: false,
  publicDir: false,
  define: { __RMD_V3_DEFAULTS__: JSON.stringify(payload), __RMD_V3_PROFILE__: JSON.stringify(JSON.stringify(profile)) },
  plugins: [{
    name: 'v3-session-entry',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === './semantics' && importer?.endsWith('/frontends/wasm/cold.ts')) {
        return { id: './compiler-v3-semantics.js', external: true };
      }
      if (id === './index' && importer?.endsWith('/frontends/wasm/cold.ts')) {
        return { id: './compiler-v3.js', external: true };
      }
    },
  }],
  build: {
    emptyOutDir: false,
    outDir: fileURLToPath(out),
    lib: { entry: fileURLToPath(entry), formats: ['es'], fileName: () => 'compiler-v3-cold.js' },
  },
});

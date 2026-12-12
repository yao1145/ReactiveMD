import { copyFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = new URL('../', import.meta.url);
const out = new URL('artifacts/compiler-v3/', root);
const binary = 'compiler-v3/target/wasm32-unknown-unknown/release/reactive_md_compiler_v3.wasm';

// Keep the experimental entry independent from the published package builds.
await build({
  root: fileURLToPath(root),
  configFile: false,
  publicDir: false,
  resolve: { alias: { 'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')) } },
  build: {
    outDir: fileURLToPath(out),
    lib: {
      entry: {
        'compiler-v3': fileURLToPath(new URL('src/local/compiler-v3/index.ts', root)),
        'compiler-v2': fileURLToPath(new URL('src/compiler/session.ts', root)),
        'assembly': fileURLToPath(new URL('src/assemblies/default-options.ts', root)),
      },
      formats: ['es'],
      fileName: (_format, name) => name + '.js',
    },
  },
});
await copyFile(new URL(binary, root), new URL('compiler-v3.wasm', out));
// Capture only the default preset identity from this exact build. Static
// Markdown needs the key on its document but never reads component schemas.
const { readLocalCompileOptions } = await import(new URL('assembly.js', out));
const defaults = readLocalCompileOptions();
if (!defaults.ok) throw new Error(defaults.message);
const entry = new URL('cold-entry.js', out);
await writeFile(entry, [
  "import { coldCompiler } from '../../src/local/compiler-v3/cold.ts';",
  'export const compileColdV3 = coldCompiler(' + JSON.stringify(defaults.componentConfigKey)
    + ', ' + JSON.stringify(Object.keys(defaults.capabilities).sort()) + ');',
  '',
].join('\n'));

// Keep the cold entry independent of the editor graph. The fallback
// dynamically imports the same session binary tested above.
await build({
  configFile: false,
  publicDir: false,
  plugins: [{
    name: 'v3-session-entry',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === './index' && importer?.endsWith('/compiler-v3/cold.ts')) {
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

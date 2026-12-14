import { mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build, parseAst } from 'vite';

const output = 'artifacts/p4-rust';
mkdirSync(output, { recursive: true });
for (const [source, target] of [['lib','experiments'],['batch','batch'],['shift','shift']]) execFileSync('rustc', ['--edition=2021', '--crate-type=cdylib', '--target', 'wasm32-unknown-unknown',
  '-C', 'opt-level=3', '-C', 'lto', '-C', 'panic=abort', '-C', 'strip=symbols',
  'compiler-v3/experiments/p4/' + source + '.rs', '-o', output + '/' + target + '.wasm'], { stdio: 'inherit' });

// Scope dispatch hooks to a private bundle of the existing implementation.
// This entry retains the ordinary TS parser, validators, semantic incremental
// session, embedded V3 Wasm, authoring services and runtime as a control.
const stages = new Map([
  ['/src/local/evaluation/expression/syntax.ts', ['r1', 'lex', 'lex(source)']],
  ['/src/local/evaluation/expression/document-call.ts', ['r1', 'scanDocumentCall', 'call(source,start)']],
  ['/src/compiler/core/syntax/inline-parser.ts', ['r2', 'parseInline', 'inline(text,start,end)']],
  ['/src/compiler/core/syntax/component-tags.ts', ['r2', 'componentTag', 'tag(text,allowTail)']],
]);
const expected = new Set(stages.keys());
const lab = fileURLToPath(new URL('lab.mjs', import.meta.url)).replaceAll('\\', '/');
await build({
  configFile: false, publicDir: false, logLevel: 'warn',
  resolve: { alias: { 'reactive-md/sdk': fileURLToPath(new URL('../../src/sdk/index.ts', import.meta.url)),
    'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')) } },
  define: { __RMD_V3_WASM__: JSON.stringify(readFileSync('compiler-v3/prebuilt.wasm').toString('base64')) },
  plugins: [{
    enforce: 'pre',
    name: 'private-wasm-candidates',
    transform(code, id) {
      if (id.replaceAll('\\','/').endsWith('/src/compiler/core/incremental/document-edit.ts')) {
        return { code: code + '\nexport { shiftMarkdown as p4Shift };', map: null };
      }
      const suffix = [...stages.keys()].find(key => id.replaceAll('\\', '/').endsWith(key));
      if (!suffix) return;
      expected.delete(suffix);
      const [lane, name, call] = stages.get(suffix);
      const fn = parseAst(code, { lang: 'ts' }).body.map(node => node.declaration ?? node)
        .find(node => node.type === 'FunctionDeclaration' && node.id?.name === name);
      if (!fn?.body) this.error('No candidate hook: ' + name);
      const begin = fn.body.start + 1, end = fn.body.end - 1;
      const prep = 'const activeP4 = __lab.lane === "' + lane + '";' +
        'const measureP4 = activeP4 && __lab.collect;' +
        'const startP4 = measureP4 ? __lab.enter() : null; try {' +
        'if (activeP4 && __lab.candidate) { const result = __lab.candidate.' + call + ';' +
        'if (result !== undefined) { __lab.hits++; return result; } }';
      const tail = '} finally { if (measureP4) __lab.leave(startP4); }';
      const extra = name === 'lex' ? '\nexport { lex as p4Lex };' : '';
      return { code: 'import { lab as __lab } from ' + JSON.stringify(lab) + ';\n' + code.slice(0,begin) +
        prep + code.slice(begin,end) + tail + code.slice(end) + extra, map: null };
    },
    buildEnd(error) { if (!error && expected.size) this.error('Missing hook: ' + [...expected]); },
  }],
  build: {
    outDir: output, emptyOutDir: false,
    lib: { entry: 'scripts/p4/experiment-host.mjs', formats: ['es'], fileName: () => 'experiment-host.mjs' },
  },
});

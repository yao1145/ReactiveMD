import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { isBuiltin, register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { moduleSpecifiers } from './module-specifiers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(root, 'dist-library');
const artifacts = path.join(root, 'artifacts', 'claude-task1');
const runtimeEntries = {
  root: path.join(dist, 'reactive-md.js'),
  compiler: path.join(dist, 'reactive-md-compiler.js'),
  standard: path.join(dist, 'reactive-md-compiler-standard.js'),
  session: path.join(dist, 'reactive-md-compiler-session.js'),
  scan: path.join(dist, 'reactive-md-scan.js'),
};
const declarationEntries = {
  root: path.join(dist, 'types', 'index.d.ts'),
  compiler: path.join(dist, 'types', 'compiler', 'index.d.ts'),
  standard: path.join(dist, 'types', 'compiler', 'standard.d.ts'),
  session: path.join(dist, 'types', 'compiler', 'session.d.ts'),
  scan: path.join(dist, 'types', 'scan', 'index.d.ts'),
};
/** Entries that promise the light compiler surface. The root entry owns the rest. */
const compilerEntries = ['compiler', 'standard'];
/**
 * Narrow host entries. They are not one-shot compilers, so they carry the
 * session or the read-only analyzer instead of the plain compile factory.
 */
const narrowEntries = ['session', 'scan'];
const m1ResidualMarkers = [
  ['@lezer', 'Lezer'],
  ['katex', 'KaTeX'],
  ['parse5', 'parse5'],
  ['remark', 'GFM/remark'],
  ['unified', 'unified'],
  ['highlight.js', 'highlight.js'],
  ['lowlight', 'lowlight'],
  ['elkjs', 'ELK'],
];

function requireFile(file, label) {
  assert.ok(existsSync(file), `${label} is missing: ${file}. Run "npm run build:lib" first.`);
  assert.ok(statSync(file).isFile(), `${label} is not a file: ${file}.`);
}

function relative(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

async function inspectRuntimeGraph(entry, label) {
  const files = [];
  const externals = [];
  const cssImports = [];
  const modules = new Set();
  let workerConstruction = 0;
  let themeProtocol = 0;
  const pending = [entry];
  const seen = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    files.push(file);
    const source = await readFile(file, 'utf8');
    if (label === 'scan runtime') {
      assert.ok(!source.includes('AGFzbQEAAA') && !source.includes('// src/compiler/frontends/wasm/'),
        `Wasm compiler leaked into the read-only scanner via ${relative(file)}`);
    }
    if (label === 'compiler runtime' || label === 'standard runtime') {
      assert.ok(!source.includes('// src/compiler/frontends/wasm/index.ts') && !source.includes('// src/compiler/frontends/wasm/project.ts'),
        `Checkpoint session leaked into ${label} via ${relative(file)}`);
    }
    // Rolldown keeps one `// src/...` provenance comment per bundled module.
    // The entry-reachable set of these comments is the true module graph.
    for (const match of source.matchAll(/^\/\/ (src\/\S+)\s*$/gm)) modules.add(match[1]);
    if (/\bnew\s+(?:Shared)?Worker\b/.test(source)) workerConstruction += 1;
    if (source.includes('data-rmd-theme')) themeProtocol += 1;
    assert.ok(!/import\s*\(\s*(?!["'`])/.test(source), `Unresolvable dynamic import in ${relative(file)}`);
    const specifiers = moduleSpecifiers(source, path.basename(file));
    for (const specifier of specifiers) {
      if (!specifier.startsWith('.')) {
        externals.push({ file: relative(file), specifier });
        continue;
      }
      if (specifier.endsWith('.css')) {
        cssImports.push({ file: relative(file), specifier });
        continue;
      }
      const target = path.resolve(path.dirname(file), specifier);
      assert.ok(existsSync(target), `Missing shared chunk ${specifier} imported by ${relative(file)} (${label})`);
      assert.ok(target.startsWith(dist + path.sep), `Bundle import ${specifier} leaves dist-library (${relative(file)})`);
      pending.push(target);
    }
  }
  files.sort();
  return { files, externals, cssImports, modules: [...modules].sort(), workerConstruction, themeProtocol };
}

/** Compiler entries are self-contained and cannot reach a root-only domain. */
function assertCompilerRuntimeBoundaries(name, graph) {
  assert.deepEqual(graph.externals, [], `Compiler ${name} bundle must be self-contained, found ${JSON.stringify(graph.externals)}`);
  assert.deepEqual(graph.cssImports, [], `CSS import reached the compiler ${name} graph: ${JSON.stringify(graph.cssImports)}`);
  assert.equal(graph.workerConstruction, 0, `Worker construction leaked into the compiler ${name} graph`);
  assert.equal(graph.themeProtocol, 0, `Theme CSS protocol leaked into the compiler ${name} graph`);
}

/**
 * Module domains that the narrow entries must not reach. They are checked
 * against the entry-reachable provenance set, so a shared chunk only fails the
 * entry that actually imports it. The session keeps its own incremental
 * modules; the scan entry must not reach them either.
 */
const narrowRuntimeForbiddenModules = {
  session: [
    [/^src\/compiler\/frontends\/wasm\/(?:sdk-one-shot|one-shot|one-shot-semantics|direct|profile)\.ts$/, 'single-pass projection'],
    [/^src\/react\//, 'React layer'],
    [/^src\/authoring\//, 'authoring catalog and commands'],
    [/^src\/components\//, 'built-in React components'],
    [/^src\/(?:compiler|local)\/transport\/worker/, 'compile worker transport'],
    [/^src\/standalone\//, 'standalone host'],
    [/^src\/export\//, 'export planning'],
    [/^src\/themes\/default\//, 'default theme implementation'],
    [/\.css(?:\?|$)/, 'stylesheet'],
  ],
  scan: [
    [/^src\/react\//, 'React layer'],
    [/^src\/authoring\//, 'authoring catalog and commands'],
    [/^src\/components\//, 'built-in React components'],
    [/^src\/(?:compiler|local)\/transport\/worker/, 'compile worker transport'],
    [/^src\/compiler\/core\/session\//, 'incremental compile session'],
    [/^src\/local\/parsing\/parse-session\.ts$/, 'incremental parse session'],
    [/^src\/compiler\/frontends\//, 'compiler frontend'],
    [/^src\/standalone\//, 'standalone host'],
    [/^src\/export\//, 'export planning'],
    [/^src\/themes\/default\//, 'default theme implementation'],
    [/\.css(?:\?|$)/, 'stylesheet'],
  ],
};
/** Domain markers that prove each narrow graph still owns its core modules. */
const narrowRuntimeRequiredModules = {
  session: ['src/compiler/core/session/compile-session.ts', 'src/compiler/core/syntax/document-parser.ts'],
  scan: ['src/local/source/authoring.ts', 'src/local/parsing/parser.ts'],
};
/** The authoring entry owns these modules; it proves the forbidden patterns detect real code. */
const authoringEvidenceModules = [
  'src/authoring/catalog.ts',
  'src/authoring/editor-commands.ts',
  'src/authoring/templates.ts',
];

/**
 * The session may carry the parser and default assembly; the scan may carry
 * the pure parser and analyzer. Neither may carry authoring UI, React,
 * stylesheets or Worker scheduling.
 */
function assertNoRetiredCompiler(graph) {
  const retired = graph.modules.filter(module => /\/compilation\/session\/(?:incremental|row-reuse)\.ts$/.test(module));
  assert.deepEqual(retired, [], 'Retired block-index compiler code leaked into a public entry');
}

function assertNarrowRuntimeBoundaries(name, graph) {
  assertNoRetiredCompiler(graph);
  assert.deepEqual(graph.externals, [], `Narrow ${name} bundle must be self-contained, found ${JSON.stringify(graph.externals)}`);
  assert.deepEqual(graph.cssImports, [], `CSS import reached the narrow ${name} graph: ${JSON.stringify(graph.cssImports)}`);
  assert.equal(graph.workerConstruction, 0, `Worker construction leaked into the narrow ${name} graph`);
  const forbidden = graph.modules.filter((module) =>
    narrowRuntimeForbiddenModules[name].some(([pattern]) => pattern.test(module)));
  assert.deepEqual(
    forbidden,
    [],
    `Narrow ${name} runtime graph must not include ${narrowRuntimeForbiddenModules[name].map(([, label]) => label).join(', ')}: ${forbidden.join(', ')}`,
  );
  for (const module of narrowRuntimeRequiredModules[name]) {
    assert.ok(graph.modules.includes(module), `Narrow ${name} runtime graph is missing ${module}`);
  }
}

/**
 * The root entry is the full core surface, so it carries the theme protocol and
 * the rest of the root-only domains. Its packaging shape is still checked: one
 * styleless, self-contained ESM graph. Domain presence is reported, not denied.
 */
function assertRootRuntimeBoundaries(graph) {
  // Cold boot includes ESM resolution/open work as well as bytes parsed.
  // Leave headroom for new features without returning to 56 tiny chunks.
  assert.ok(graph.files.length <= 42, 'SDK root has ' + graph.files.length + ' files; check static chunk boundaries');
  assertNoRetiredCompiler(graph);
  assert.deepEqual(graph.externals, [], `Root bundle must be self-contained, found ${JSON.stringify(graph.externals)}`);
  assert.deepEqual(graph.cssImports, [], `CSS import reached the root graph: ${JSON.stringify(graph.cssImports)}`);
}

/**
 * Root-only domains, detected through literals that survive bundling. Each
 * marker is unique to one root domain in `src/`; the root graph reports which
 * ones it carries, so the compiler assertions cannot pass on dead strings.
 */
const rootOnlyDomains = [
  [/compile worker/, 'compile worker protocol'],
  [/["']incremental["']/, 'incremental compile session'],
  [/unretainable/, 'state retention'],
  [/reactive-md-html\/v1/, 'shareable HTML envelope'],
  [/local\.extension\.contract-metadata/, 'export validation'],
  [/local\.extension\.bundle-integrity/, 'export bundle planning'],
  [/This channel operation is unavailable\./, 'named network channels'],
  [/md-document local-document/, 'React document renderer'],
  [/reactive-md-mounted/, 'standalone host mount'],
];

/** The same domains in the declaration graph, where module paths are visible. */
const rootOnlyDeclarationPaths = [
  [/(?:^|\/)transport\/worker\.d\.ts$/, 'compile worker protocol'],
  [/(?:^|\/)compiler\/core\/session\/compile-session\.d\.ts$/, 'incremental compile session'],
  [/(?:^|\/)compilation\/session\/(?:incremental|row-reuse)\.d\.ts$/, 'retired compiler declaration'],
  [/(?:^|\/)parsing\/parse-session\.d\.ts$/, 'incremental parse session'],
  [/(?:^|\/)runtime\/retention\.d\.ts$/, 'state retention'],
  [/(?:^|\/)shareable\.d\.ts$/, 'shareable HTML envelope'],
  [/(?:^|\/)export\//, 'export planning'],
  [/(?:^|\/)react\//, 'React entry'],
  [/(?:^|\/)standalone\//, 'standalone host'],
];
/** The standard assembly installs the default preset; only the minimal entry may not. */
const minimalCompilerDeclarationPaths = [
  [/(?:^|\/)(?:presets\/|default-(?:components|semantics|authoring)\.d\.ts$)/, 'default preset'],
];
/** Narrow entries publish their own declarations and must stay equally closed. */
const narrowDeclarationForbiddenPaths = {
  session: [
    [/(?:^|\/)react\//, 'React entry'],
    [/(?:^|\/)authoring\//, 'authoring catalog and commands'],
    [/(?:^|\/)components\//, 'built-in React components'],
    [/(?:^|\/)transport\/worker\.d\.ts$/, 'compile worker transport'],
    [/(?:^|\/)standalone\//, 'standalone host'],
    [/(?:^|\/)export\//, 'export planning'],
    [/(?:^|\/)vite\//, 'Vite integration'],
  ],
  scan: [
    [/(?:^|\/)react\//, 'React entry'],
    [/(?:^|\/)authoring\//, 'authoring catalog and commands'],
    [/(?:^|\/)components\//, 'built-in React components'],
    [/(?:^|\/)transport\/worker\.d\.ts$/, 'compile worker transport'],
    [/(?:^|\/)compiler\/core\/session\//, 'incremental compile session'],
    [/(?:^|\/)parsing\/parse-session\.d\.ts$/, 'incremental parse session'],
    [/(?:^|\/)standalone\//, 'standalone host'],
    [/(?:^|\/)export\//, 'export planning'],
    [/(?:^|\/)vite\//, 'Vite integration'],
  ],
};
const narrowDeclarationRequiredFiles = {
  session: ['dist-library/types/local/compilation/dispatch.d.ts', 'dist-library/types/compiler/core/session/worker-session.d.ts'],
  scan: ['dist-library/types/local/source/authoring.d.ts'],
};

function declarationCandidates(specifier, from) {
  return [
    new URL(`${specifier}.d.ts`, from),
    new URL(specifier.replace(/\.js$/, '.d.ts'), from),
    new URL(`${specifier}/index.d.ts`, from),
  ];
}

function forbiddenTypeSpecifier(specifier) {
  return /^(?:react(?:-dom)?|@types\/react(?:-dom)?|@codemirror|vite)(?:\/|$)/.test(specifier)
    || /^node:/.test(specifier)
    || /(^|\/)(?:worker|session|incremental|retention|editor|standalone)(\/|\.|$)/.test(specifier)
    || /(^|\/)react(\/|\.|$)/.test(specifier);
}

/**
 * `strict` applies the compiler promise per specifier. The root entry keeps the
 * same walker for its dependency list; its domain paths are asserted once against
 * the collected file set instead.
 */
async function inspectDeclarationGraph(entry, strict) {
  const files = [];
  const externals = [];
  const pending = [pathToFileURL(entry)];
  const seen = new Set();
  while (pending.length) {
    const url = pending.pop();
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    files.push(fileURLToPath(url));
    const source = await readFile(fileURLToPath(url), 'utf8');
    for (const specifier of moduleSpecifiers(source, 'module.d.ts')) {
      assert.ok(
        !strict || !forbiddenTypeSpecifier(specifier),
        `Forbidden type dependency ${specifier} in ${relative(fileURLToPath(url))}`,
      );
      if (!specifier.startsWith('.')) {
        externals.push({ file: relative(fileURLToPath(url)), specifier });
        continue;
      }
      const target = declarationCandidates(specifier, url).find((candidate) => {
        try { return statSync(fileURLToPath(candidate)).isFile(); } catch { return false; }
      });
      assert.ok(target, `Missing declaration ${specifier} imported by ${relative(fileURLToPath(url))}`);
      pending.push(target);
    }
  }
  files.sort();
  return { files, externals };
}

function residualDependencies(sources) {
  const text = sources.join('\n').toLowerCase();
  return m1ResidualMarkers.filter(([marker]) => text.includes(marker)).map(([, label]) => label);
}

async function verifyBrowserConsumption() {
  const consumer = await mkdtemp(path.join(os.tmpdir(), 'reactive-md-compiler-browser-'));
  const entry = path.join(consumer, 'entry.js');
  await writeFile(entry, [
    "import { createCompiler } from 'reactive-md/compiler';",
    "import { createStandardCompiler } from 'reactive-md/compiler/standard';",
    "const minimal = createCompiler().compile('# Browser minimal\\n\\nParagraph.');",
    "const standard = createStandardCompiler().compile('<number bind=\"count\" label=\"Count\" initial=\"3\">');",
    'globalThis.__reactiveMdCompilerEntry = { minimal, standard };',
  ].join('\n'));
  const outDir = path.join(consumer, 'dist');
  await build({
    configFile: false,
    root: consumer,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [{
      name: 'compiler-consumer-reject-node-builtins',
      resolveId(id) {
        if (isBuiltin(id)) throw new Error(`Node builtin in browser compiler consumer: ${id}`);
      },
    }],
    resolve: {
      alias: [
        { find: /^reactive-md\/compiler\/standard$/, replacement: runtimeEntries.standard },
        { find: /^reactive-md\/compiler$/, replacement: runtimeEntries.compiler },
      ],
    },
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      target: 'es2022',
      lib: { entry, formats: ['iife'], name: 'ReactiveMdCompilerConsumer', fileName: () => 'consumer.js' },
    },
  });
  const code = await readFile(path.join(outDir, 'consumer.js'), 'utf8');
  assert.ok(code.length > 0, 'Browser production build produced no code');
  assert.ok(!moduleSpecifiers(code).some(isBuiltin), 'Browser production bundle imports a Node builtin');
  assert.ok(!/\brequire\s*\(/.test(code), 'Browser production bundle contains require()');
  assert.ok(!/\bprocess\s*\.\s*(?:env|platform|versions|argv)\b/.test(code), 'Browser production bundle reads process');

  const context = vm.createContext({
    console,
    performance,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    structuredClone,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    crypto,
  });
  vm.runInContext(code, context, { filename: 'compiler-production-browser.js', timeout: 15000 });
  const compiled = context.__reactiveMdCompilerEntry;
  assert.ok(compiled, 'Browser production bundle did not run');
  assert.equal(compiled.minimal.ok, true, JSON.stringify(compiled.minimal.diagnostics));
  assert.equal(compiled.standard.ok, true, JSON.stringify(compiled.standard.diagnostics));
  return { bytes: code.length };
}

const blockedLoader = await mkdtemp(path.join(os.tmpdir(), 'reactive-md-compiler-loader-'));
const loaderFile = path.join(blockedLoader, 'blocked-loader.mjs');
await writeFile(loaderFile, `
const blocked = [
  /^react(?:$|\\/)/,
  /^react-dom(?:$|\\/)/,
  /^scheduler(?:$|\\/)/,
  /^@codemirror(?:$|\\/)/,
  /^vite(?:$|\\/)/,
  /^vitest(?:$|\\/)/,
  /^node:/,
  /^file:.*\\.css(?:\\?|$)/,
  /(?:^|\\/)(?:worker|incremental|session|retention)(?:\\.js|\\/|$)/,
  /(?:^|\\/)theme\\.js$/,
  /(?:^|\\/)react\\//,
  /(?:^|\\/)editor\\//,
];
const publicNarrowEntries = new Set(['reactive-md/compiler/session', 'reactive-md/scan']);
export async function resolve(specifier, context, nextResolve) {
  if (!publicNarrowEntries.has(specifier) && blocked.some((pattern) => pattern.test(specifier))) {
    throw new Error('Blocked module in compiler isolation check: ' + specifier);
  }
  return nextResolve(specifier, context);
}
`);

const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.deepEqual(pkg.exports['./compiler'], {
  types: './dist-library/types/compiler/index.d.ts',
  import: './dist-library/reactive-md-compiler.js',
});
assert.deepEqual(pkg.exports['./compiler/standard'], {
  types: './dist-library/types/compiler/standard.d.ts',
  import: './dist-library/reactive-md-compiler-standard.js',
});
assert.deepEqual(pkg.exports['./compiler/session'], {
  types: './dist-library/types/compiler/session.d.ts',
  import: './dist-library/reactive-md-compiler-session.js',
});
assert.deepEqual(pkg.exports['./scan'], {
  types: './dist-library/types/scan/index.d.ts',
  import: './dist-library/reactive-md-scan.js',
});
assert.deepEqual(pkg.exports['.'], {
  types: './dist-library/types/index.d.ts',
  import: './dist-library/reactive-md.js',
});
for (const [name, file] of Object.entries(runtimeEntries)) requireFile(file, `${name} runtime entry`);
for (const [name, file] of Object.entries(declarationEntries)) requireFile(file, `${name} declaration entry`);

const runtimeFiles = {};
const runtimeGraphs = {};
const runtimeGraph = {};
const runtimeSources = {};
for (const [name, entry] of Object.entries(runtimeEntries)) {
  const graph = await inspectRuntimeGraph(entry, `${name} runtime`);
  if (compilerEntries.includes(name)) assertCompilerRuntimeBoundaries(name, graph);
  else if (narrowEntries.includes(name)) assertNarrowRuntimeBoundaries(name, graph);
  else assertRootRuntimeBoundaries(graph);
  runtimeFiles[name] = graph.files;
  runtimeGraphs[name] = graph;
  runtimeGraph[name] = graph.files.map(relative);
  runtimeSources[name] = (await Promise.all(graph.files.map((file) => readFile(file, 'utf8')))).join('\n');
}
const declarationFiles = {};
const declarationExternals = {};
const declarationGraph = {};
for (const [name, entry] of Object.entries(declarationEntries)) {
  const graph = await inspectDeclarationGraph(entry, compilerEntries.includes(name));
  declarationFiles[name] = graph.files;
  declarationExternals[name] = graph.externals;
  declarationGraph[name] = graph.files.map(relative);
}
for (const name of narrowEntries) {
  assert.deepEqual(
    declarationExternals[name],
    [],
    `Narrow ${name} declarations must be self-contained, found ${JSON.stringify(declarationExternals[name])}`,
  );
  const domains = narrowDeclarationForbiddenPaths[name];
  const forbidden = declarationGraph[name].filter((file) => domains.some(([pattern]) => pattern.test(file)));
  assert.deepEqual(
    forbidden,
    [],
    `Narrow ${name} declaration graph must not include ${domains.map(([, label]) => label).join(', ')}: ${forbidden.join(', ')}`,
  );
  for (const file of narrowDeclarationRequiredFiles[name]) {
    assert.ok(
      declarationGraph[name].includes(file),
      `Narrow ${name} declaration graph is missing ${file}`,
    );
  }
}
/** The authoring entry proves the narrow-entry module markers detect real code. */
const authoringEvidenceEntry = path.join(dist, 'reactive-md-authoring.js');
requireFile(authoringEvidenceEntry, 'authoring evidence entry');
// Explicit compatibility and host-supplied Wasm may share the parser,
// never the default entry's inline binary.
for (const name of ['compiler-v2', 'compiler-v3-external']) {
  const graph = await inspectRuntimeGraph(path.join(dist, 'reactive-md-' + name + '.js'), name);
  for (const file of graph.files) {
    assert.ok(!(await readFile(file, 'utf8')).includes('AGFzbQEAAA'), name + ' embeds Wasm via ' + relative(file));
  }
}
const authoringEvidence = await inspectRuntimeGraph(authoringEvidenceEntry, 'authoring evidence graph');
for (const module of authoringEvidenceModules) {
  assert.ok(
    authoringEvidence.modules.includes(module),
    `Authoring evidence graph is missing ${module}; narrow-entry module markers would be meaningless`,
  );
}

/**
 * The full assembly owns the worker protocol, the incremental session,
 * retention, shareable HTML, export code, React rendering, the standalone host
 * and the default preset. Each marker below is unique to one of those domains
 * in `src/`, so a hit in a compiler graph means the light split has regressed.
 */
for (const name of compilerEntries) {
  for (const [pattern, label] of rootOnlyDomains) {
    assert.ok(
      !pattern.test(runtimeSources[name]),
      `Compiler ${name} runtime graph must not include the ${label} (matched ${pattern})`,
    );
  }
}
for (const name of compilerEntries) {
  const domains = name === 'compiler'
    ? [...rootOnlyDeclarationPaths, ...minimalCompilerDeclarationPaths]
    : rootOnlyDeclarationPaths;
  const forbidden = declarationGraph[name].filter((file) =>
    domains.some(([pattern]) => pattern.test(file)));
  assert.deepEqual(
    forbidden,
    [],
    `Compiler ${name} declaration graph must not include root-only domains: ${forbidden.join(', ')}`,
  );
}
/** The root graph reports the markers it carries, proving they detect real code. */
const rootMarkerEvidence = rootOnlyDomains
  .filter(([pattern]) => pattern.test(runtimeSources.root))
  .map(([, label]) => label);
assert.ok(
  rootMarkerEvidence.includes('compile worker protocol')
    && rootMarkerEvidence.includes('shareable HTML envelope'),
  `Root graph is missing expected core markers: ${rootMarkerEvidence.join(', ') || 'none'}`,
);

/**
 * The minimal entry installs no preset. Its runtime and type graph must not
 * reach the default component manifests or authoring copy; the standard entry
 * keeps both, proving the markers are meaningful.
 */
const minimalPresetMarkers = [
  ['reactive-md/${', 'default component manifest ids'],
  ['Input controls', 'default authoring copy'],
];
for (const [marker, label] of minimalPresetMarkers) {
  assert.ok(
    !runtimeSources.compiler.includes(marker),
    `Minimal compiler runtime graph must not include ${label} (found "${marker}")`,
  );
}
assert.ok(
  runtimeSources.standard.includes('reactive-md/${') && runtimeSources.standard.includes('Input controls'),
  'The standard compiler must still carry the default preset and its authoring copy',
);
/**
 * Specialized abilities are installed by the full assembly only. The minimal
 * core keeps CommonMark, RMD structure, expressions, bindings and budgets.
 */
const minimalCapabilityMarkers = [
  ['@lezer', 'Lezer block planning'],
  ['parse5', 'native HTML parsing'],
  ['remark-gfm', 'GFM syntax'],
  ['katex', 'KaTeX display'],
  ['sampleImplicit', 'plot curve sampling'],
];
for (const [marker, label] of minimalCapabilityMarkers) {
  assert.ok(
    !runtimeSources.compiler.toLowerCase().includes(marker),
    `Minimal compiler runtime graph must not include ${label} (found "${marker}")`,
  );
}
assert.ok(
  runtimeSources.standard.toLowerCase().includes('@lezer') && runtimeSources.standard.toLowerCase().includes('parse5'),
  'The standard compiler must still carry GFM, native HTML and Lezer planning',
);

const browser = await verifyBrowserConsumption();

async function expectBlocked(specifier) {
  let caught;
  try {
    await import(specifier);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, `The isolation loader allowed ${specifier}`);
  assert.match(caught.message, /Blocked module/, `Unexpected isolation error for ${specifier}: ${caught.message}`);
}

register(pathToFileURL(loaderFile).href);
assert.equal(typeof globalThis.document, 'undefined', 'The isolation check must run without DOM globals');
assert.equal(typeof globalThis.window, 'undefined', 'The isolation check must run without DOM globals');
await expectBlocked('react');
await expectBlocked('react-dom');
await expectBlocked('@codemirror/state');
await expectBlocked('node:fs');

const compilerEntry = await import('reactive-md/compiler');
const standardEntry = await import('reactive-md/compiler/standard');
assert.equal(typeof compilerEntry.createCompiler, 'function');
assert.equal(typeof compilerEntry.CompilerConfigurationError, 'function');
assert.equal(typeof standardEntry.createStandardCompiler, 'function');
assert.throws(
  () => compilerEntry.createCompiler({ limits: { maxSyntaxNodes: 0 } }),
  (error) => error instanceof compilerEntry.CompilerConfigurationError,
  'Compiler factory must throw CompilerConfigurationError',
);
const minimal = compilerEntry.createCompiler().compile('# Node ESM compiler entry\n\nParagraph.');
assert.equal(minimal.ok, true, JSON.stringify(minimal.diagnostics));
assert.equal(minimal.document.syntax, 'local');
const standard = standardEntry.createStandardCompiler().compile('<number bind="count" label="Count" initial="2">');
assert.equal(standard.ok, true, JSON.stringify(standard.diagnostics));
assert.equal(standard.document.bindings.count.initial, 2);
assert.equal(standard.status, 'valid');
assert.ok(Object.isFrozen(standard.program.nodes));
const damagedSource = '<alert>\n{{ missing }}\n\n## After\n\nReadable';
const recovered = standardEntry.createStandardCompiler({ strict: false }).compile(damagedSource);
assert.equal(recovered.status, 'recovered', JSON.stringify(recovered.diagnostics));
assert.ok(recovered.recoveries.length > 0);
assert.ok(Object.isFrozen(recovered.program));
assert.equal(standardEntry.createStandardCompiler().compile(damagedSource).status, 'failed');

const sessionEntry = await import('reactive-md/compiler/session');
const scanEntry = await import('reactive-md/scan');
assert.equal(typeof sessionEntry.createLocalCompileSession, 'function');
assert.equal(typeof sessionEntry.LocalCompileSession, 'function');
assert.equal(typeof sessionEntry.localCompileOptionsKey, 'function');
assert.equal(typeof sessionEntry.localCompileOptionsKey({ strict: false }), 'string');
const narrowSource = '<number bind="count" label="Count" initial="1">\n\nTotal: {{ count }}\n\nA second paragraph keeps the block index reusable.';
const narrowSession = sessionEntry.createLocalCompileSession();
try {
  const first = narrowSession.compile(narrowSource, undefined, 'final');
  assert.equal(first.ok, true, JSON.stringify(first.diagnostics));
  assert.equal(first.status, 'valid');
  const repeated = narrowSession.compile(narrowSource, undefined, 'final');
  assert.equal(repeated.ok, true, JSON.stringify(repeated.diagnostics));
  assert.equal(repeated.status, 'valid');
  assert.equal(narrowSession.stats.mode, 'cached', 'The session must reuse an unchanged snapshot');
  const edited = narrowSession.compile(`${narrowSource}\n\nAnother clause.`, undefined, 'final');
  assert.equal(edited.ok, true, JSON.stringify(edited.diagnostics));
  assert.equal(edited.status, 'valid');
} finally {
  narrowSession.dispose();
}
assert.throws(() => narrowSession.compile(narrowSource), /disposed/, 'A disposed session must reject further compiles');

assert.deepEqual(Object.keys(scanEntry), ['analyzeLocalSource']);
const scanned = scanEntry.analyzeLocalSource(narrowSource);
assert.ok(scanned.tokens.some((token) => token.kind === 'tag' && token.range.start === 1), 'Scan must report the opening tag');
assert.ok(scanned.tokens.some((token) => token.kind === 'attribute'), 'Scan must report attributes');
assert.ok(scanned.tokens.some((token) => token.kind === 'expression'), 'Scan must report interpolation expressions');
const scannedBinding = scanned.bindings.find((binding) => binding.name === 'count');
assert.ok(scannedBinding && scannedBinding.declarations.length === 1, 'Scan must report the binding declaration');
assert.equal(narrowSource.slice(scannedBinding.declarations[0].start, scannedBinding.declarations[0].end), 'count');
assert.equal(narrowSource.slice(scannedBinding.references[0].start, scannedBinding.references[0].end), 'count');
assert.ok(scanned.diagnostics.length === 0, JSON.stringify(scanned.diagnostics));
const scannedFailure = scanEntry.analyzeLocalSource('<number bind="count">');
assert.ok(scannedFailure.diagnostics.some((diagnostic) => diagnostic.code === 'local.label.required'));
assert.deepEqual(scanEntry.analyzeLocalSource('<number bind="count">', undefined, { diagnostics: false }).diagnostics, []);

const residual = residualDependencies(Object.values(runtimeSources));
const minimalResidual = residualDependencies([runtimeSources.compiler]);

function graphBytes(files) {
  return files.reduce((total, file) => total + statSync(file).size, 0);
}
const sizes = Object.fromEntries(Object.keys(runtimeEntries).map((name) => [name, {
  runtime: {
    files: runtimeFiles[name].length,
    bytes: graphBytes(runtimeFiles[name]),
    entryBytes: statSync(runtimeEntries[name]).size,
  },
  declarations: {
    files: declarationFiles[name].length,
    bytes: graphBytes(declarationFiles[name]),
  },
}]));
const boundaries = Object.fromEntries(Object.keys(runtimeEntries).map((name) => [name, {
  workerConstruction: runtimeGraphs[name].workerConstruction,
  themeProtocol: runtimeGraphs[name].themeProtocol,
  cssImports: runtimeGraphs[name].cssImports,
  externalImports: runtimeGraphs[name].externals,
  declarationExternalImports: declarationExternals[name],
}]));

const report = {
  status: 'passed',
  createdAt: new Date().toISOString(),
  entries: {
    runtime: Object.fromEntries(Object.entries(runtimeEntries).map(([name, file]) => [name, relative(file)])),
    declarations: Object.fromEntries(Object.entries(declarationEntries).map(([name, file]) => [name, relative(file)])),
  },
  sizes,
  runtimeGraph,
  declarationGraph,
  browser,
  isolation: {
    dom: false,
    blockedModules: ['react', 'react-dom', 'scheduler', '@codemirror/*', 'node:*', 'CSS', 'worker/incremental/theme modules'],
    directEsmCompile: true,
    narrowEntries: {
      session: 'create, compile final, reuse cached snapshot, edit, dispose',
      scan: 'analyze tags, attributes, expressions, bindings and diagnostics',
    },
  },
  boundaries: {
    rootOnlyDomains: rootOnlyDomains.map(([, label]) => label),
    rootOnlyDeclarationPaths: rootOnlyDeclarationPaths.map(([, label]) => label),
    minimalCompilerDeclarationPaths: minimalCompilerDeclarationPaths.map(([, label]) => label),
    narrowRuntimeForbiddenModules: Object.fromEntries(
      Object.entries(narrowRuntimeForbiddenModules).map(([name, domains]) => [name, domains.map(([, label]) => label)]),
    ),
    narrowDeclarationForbiddenPaths: Object.fromEntries(
      Object.entries(narrowDeclarationForbiddenPaths).map(([name, domains]) => [name, domains.map(([, label]) => label)]),
    ),
    rootEvidence: rootMarkerEvidence,
    authoringEvidence: authoringEvidenceModules,
    observed: boundaries,
  },
  residualM1Dependencies: residual,
  residualByEntry: Object.fromEntries(Object.entries(runtimeSources).map(([name, source]) => [name, residualDependencies([source])])),
  m4Todos: [
    'CommonMark (unified/remark-parse) stays in the core body parser by design.',
    'GFM syntax, native HTML, Lezer planning, KaTeX display and plot sampling stay in the standard assembly.',
    'Verify the final packed tarball in a clean consumer and repeat the declaration graph check.',
  ],
};
await mkdir(artifacts, { recursive: true });
await writeFile(path.join(artifacts, 'compiler-entry-report.json'), JSON.stringify(report, null, 2));
const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
console.log(`PASS compiler entry packaging and isolation (graphs: root ${sizes.root.runtime.files} files/${kib(sizes.root.runtime.bytes)}, compiler ${sizes.compiler.runtime.files} files/${kib(sizes.compiler.runtime.bytes)}, standard ${sizes.standard.runtime.files} files/${kib(sizes.standard.runtime.bytes)}, session ${sizes.session.runtime.files} files/${kib(sizes.session.runtime.bytes)}, scan ${sizes.scan.runtime.files} files/${kib(sizes.scan.runtime.bytes)}; browser bundle ${browser.bytes} bytes, minimal residual: ${minimalResidual.join(', ') || 'none'}, all entries residual: ${residual.join(', ') || 'none'})`);

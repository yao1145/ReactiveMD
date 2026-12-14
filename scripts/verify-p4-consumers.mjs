// Copy the published example into an empty project. Never resolve against a checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: flags } = parseArgs({ options: {
  engine: { type: 'string' }, editor: { type: 'string' }, output: { type: 'string' },
  selector: { type: 'string' }, functions: { type: 'boolean' },
  browser: { type: 'string' }, 'install-only': { type: 'boolean' },
} });
assert.equal(!!flags.engine, !!flags.editor, 'Supply both --engine <tgz> and --editor <tgz>, or neither');
if (flags.selector || flags.functions) assert.ok(flags.engine, 'Extensions need a candidate pair');
if (flags.browser) assert.ok(['chromium', 'firefox', 'webkit'].includes(flags.browser));
const source = fileURLToPath(new URL('../examples/p4-consumers/', import.meta.url));
const project = flags.output ? resolve(flags.output) : mkdtempSync(join(tmpdir(), 'rmd-p4-consumers-'));
assert.ok(!project.startsWith(source), 'Choose a directory outside the example');
if (flags.output) mkdirSync(project); // refuse a populated directory or stale install
console.log('P4 consumer:', project);

const json = file => JSON.parse(readFileSync(join(project, file), 'utf8'));
const write = (file, data) => writeFileSync(join(project, file), JSON.stringify(data, null, 2) + '\n');
const digest = (bytes, algorithm = 'sha256') =>
  createHash(algorithm).update(bytes).digest(algorithm === 'sha512' ? 'base64' : 'hex');
const integrity = bytes => 'sha512-' + digest(bytes, 'sha512');
const report = { mode: flags.engine ? 'candidate' : 'published', node: process.version, platform: process.platform,
  formula: flags.functions ? 'document-function' : 'arithmetic', selector: !!flags.selector,
  packages: {}, passed: [], status: 'running' };
const env = { ...process.env, NODE_ENV: 'development', npm_config_audit: 'false', npm_config_fund: 'false',
  npm_config_legacy_peer_deps: 'false', npm_config_strict_peer_deps: 'true', npm_config_force: 'false' };
delete env.NODE_PATH;
delete env.NODE_OPTIONS;
const npmCLI = process.env.npm_execpath || (process.platform === 'win32'
  ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined);
const run = (bin, args) => execFileSync(bin, args, { cwd: project, env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
const npm = (name, args) => {
  const log = join(project, name + '.log');
  try {
    const text = (npmCLI ? run(process.execPath, [npmCLI, ...args]) : run('npm', args)).toString('utf8');
    writeFileSync(log, text);
    report.passed.push(name);
    console.log('PASS', name);
    return text;
  } catch (error) {
    report.failedStep = name;
    writeFileSync(log, String(error.stdout ?? '') + '\n' + String(error.stderr ?? error.message));
    throw new Error(name + ': see ' + log, { cause: error });
  }
};
const archives = {
  'reactive-md': { path: flags.engine, version: '0.11.0', sha256: '338716b2661ade9f5bb1d2a84ca3ac9087112bf40ff566b8b105a83be6d70043' },
  'reactive-md-editor': { path: flags.editor, version: '0.4.0', sha256: '6a25ef77fb6f6a93fdf1368e4088c9754f36bc1d1b67e7aa20e9c9e050372fd0' },
};

if (flags.selector) archives['reactive-md-discount-selector'] = { path: flags.selector };

function checkArchive(pkg, name, item) {
  let file;
  if (item.path) {
    file = resolve(item.path);
  } else {
    const url = 'https://registry.npmjs.org/' + name + '/-/' + name + '-' + item.version + '.tgz';
    assert.equal(json('package-lock.json').packages['node_modules/' + name].resolved, url);
    const [packed] = JSON.parse(npm('registry-' + name, ['pack', url, '--ignore-scripts', '--json',
      '--pack-destination', 'vendor']));
    assert.equal(packed.filename, name + '-' + item.version + '.tgz');
    file = join(project, 'vendor', packed.filename);
  }
  assert.ok(lstatSync(file).isFile());
  const bytes = readFileSync(file);
  const sha256 = digest(bytes);
  if (!item.path) assert.equal(sha256, item.sha256, name + ': changed registry archive');
  const metadata = JSON.parse(run('tar', ['-xOf', file, 'package/package.json']).toString('utf8'));
  assert.equal(metadata.name, name);
  assert.match(metadata.version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
  if (item.path) {
    const relative = 'vendor/' + name + '-' + metadata.version + '-' + sha256.slice(0, 12) + '.tgz';
    copyFileSync(file, join(project, relative));
    pkg.dependencies[name] = 'file:' + relative;
    file = join(project, relative);
  } else {
    assert.equal(metadata.version, item.version);
    assert.equal(pkg.dependencies[name], item.version);
  }
  item.file = file;
  report.packages[name] = { sha256, integrity: integrity(bytes), version: metadata.version, tarball: basename(file) };
}

function verifyTree(pkg) {
  const lock = json('package-lock.json').packages;
  const installed = json('node_modules/.package-lock.json').packages;
  for (const name of Object.keys(pkg.dependencies)) {
    const path = 'node_modules/' + name;
    const info = json(path + '/package.json');
    const expected = report.packages[name] ??= { version: pkg.dependencies[name], integrity: lock[path].integrity };
    assert.equal(lock[''].dependencies[name], pkg.dependencies[name]);
    assert.equal(info.name, name);
    assert.equal(info.version, expected.version);
    assert.equal(realpathSync(join(project, path)), join(realpathSync(project), path));
    for (const tree of [lock, installed]) {
      assert.deepEqual(Object.keys(tree).filter(p => p === path || p.endsWith('/' + path)), [path], 'Duplicate ' + name);
      assert.equal(tree[path].integrity, expected.integrity);
      assert.equal(tree[path].version, info.version);
      assert.deepEqual(tree[path].peerDependencies, info.peerDependencies);
      if (pkg.dependencies[name].startsWith('file:')) assert.equal(tree[path].resolved, pkg.dependencies[name]);
      else assert.equal(new URL(tree[path].resolved).origin, 'https://registry.npmjs.org');
    }
    expected.resolved = lock[path].resolved;
    expected.peers = info.peerDependencies;
  }
  const entries = ['react', 'react-dom/client', 'react-dom/server', 'reactive-md', 'reactive-md/react',
    'reactive-md/compiler/v3-external', 'reactive-md/compiler/v3.wasm', 'reactive-md/styles.css',
    'reactive-md-editor', 'reactive-md-editor/styles.css'];
  if (flags.selector) entries.push('reactive-md-discount-selector', 'reactive-md-discount-selector/react');
  const urls = JSON.parse(run(process.execPath, ['--input-type=module', '-e',
    'console.log(JSON.stringify(' + JSON.stringify(entries) + '.map(id => import.meta.resolve(id))))']));
  report.entries = {};
  entries.forEach((entry, i) => {
    const name = entry.split('/')[0];
    const prefix = realpathSync(join(project, 'node_modules', name)) + sep;
    const path = realpathSync(fileURLToPath(urls[i]));
    assert.ok(path.startsWith(prefix), entry + ': escaped isolated install');
    const relative = path.slice(prefix.length).replaceAll('\\', '/');
    const bytes = readFileSync(path);
    if (archives[name]) {
      const packed = run('tar', ['-xOf', archives[name].file, 'package/' + relative]);
      assert.equal(digest(bytes), digest(packed), entry + ': different installed bytes');
    }
    report.entries[entry] = { relative, sha256: digest(bytes) };
  });
  report.passed.push('public-entries-and-singletons');
}

try {
  for (const file of ['package.json', 'package-lock.json', 'quote.mjs', 'index.html', 'build.mjs', 'verify.mjs',
    'browser', 'editor', 'ssr']) cpSync(join(source, file), join(project, file), { recursive: true });
  const pkg = json('package.json');
  const declarations = flags.functions ? ' --document-expressions dist/declarations.json' : '';
  if (flags.functions) {
    copyFileSync(join(source, 'extras/functions.mjs'), join(project, 'quote.mjs'));
    const command = 'reactive-md build dist/quote.reactive.md' + declarations;
    pkg.scripts.export = command + ' --mode static -o dist/static.html && ' + command + ' -o dist/offline.html';
  }
  if (flags.selector) {
    cpSync(join(source, 'extras/selector'), join(project, 'selector'), { recursive: true });
    const command = 'reactive-md build dist/selector.reactive.md --project-root selector' + declarations;
    pkg.scripts['export:selector'] = command + ' --mode static -o dist/selector-static.html && '
      + command + ' -o dist/selector-interactive.html';
    const index = join(project, 'index.html');
    writeFileSync(index, readFileSync(index, 'utf8').replace('</ol>',
      '  <li><a href="./selector/">Editor with the discount plugin</a></li>\n  </ol>'));
  }
  mkdirSync(join(project, 'vendor'));
  report.npm = npm('npm-version', ['--version']).trim();
  for (const [name, item] of Object.entries(archives)) checkArchive(pkg, name, item);
  const strict = ['--strict-peer-deps', '--no-legacy-peer-deps', '--no-force'];
  if (flags.engine) {
    write('package.json', pkg);
    npm('candidate-lock', ['install', '--package-lock-only', '--ignore-scripts', ...strict]);
  }
  const lockHash = () => digest(readFileSync(join(project, 'package-lock.json')));
  report.lockSha256 = lockHash();
  npm('strict-ci', ['ci', ...strict]);
  assert.equal(lockHash(), report.lockSha256, 'npm ci changed lockfile');
  npm('npm-ls', ['ls', '--all']);
  verifyTree(pkg);
  if (flags.functions) {
    const { offer, source: quote } = await import(pathToFileURL(join(project, 'quote.mjs')));
    const fixture = JSON.parse(readFileSync(new URL('../tests/fixtures/p4-document-expressions.json', import.meta.url), 'utf8'));
    assert.deepEqual(offer, fixture.offer);
    assert.equal(quote, fixture.source);
    report.passed.push('document-expression-contract');
  }
  if (flags['install-only']) {
    report.status = 'installed-only';
  } else {
    env.NODE_ENV = 'production';
    npm('production-build', ['run', 'build']);
    npm('browsers', ['test', ...(flags.browser ? ['--', flags.browser] : [])]);
    report.checks = json('dist/consumer-check.json');
    assert.equal(report.checks.verified, true);
    report.status = flags.browser ? 'single-browser' : 'verified';
  }
  console.log(report.status, project);
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally { write('consumer-result.json', report); }

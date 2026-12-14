// Trusted committed sources only. --prepare stages new pins in isolated copies;
// the default acceptance run never re-locks, patches or repins a consumer.
import assert from 'node:assert/strict';
import { verifyMatrixEvidence } from './release-matrix-evidence.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const prepare = args[0] === '--prepare';
if (prepare) args.shift();
assert.equal(args.length, 3, 'Usage: node scripts/verify-release-matrix.mjs [--prepare] <engine> <editor> <demo>');
const out = mkdtempSync(join(tmpdir(), 'rmd-release-'));
console.log('Local evidence:', out);
const env = { ...process.env, NO_COLOR: '1', npm_config_audit: 'false', npm_config_fund: 'false',
  npm_config_strict_peer_deps: 'true', npm_config_legacy_peer_deps: 'false', npm_config_force: 'false' };
for (const key of ['DEMO_URL', 'RMD_V3_CONSUMER', 'RMD_V3_BROWSER_ROUNDS', 'PLAYWRIGHT_CHANNEL']) delete env[key];
const npmCli = process.env.npm_execpath || (process.platform === 'win32'
  ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined);
const options = { windowsHide: true, maxBuffer: 32 * 1024 * 1024, env };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const run = (bin, argv, cwd) => execFileSync(bin, argv, { ...options, cwd });
const passed = [];
function check(cwd, bin, argv, step) {
  const execution = spawnSync(bin, argv, { ...options, cwd, encoding: 'utf8' });
  if (execution.error) throw execution.error;
  const log = execution.stdout + '\n' + execution.stderr;
  writeFileSync(join(out, step + '.log'), log);
  assert.equal(execution.status, 0, step + ': ' + log.slice(-2000));
  passed.push(step);
  console.log('PASS', step);
  return execution.stdout;
}
const npm = (cwd, argv, step) => npmCli
  ? check(cwd, process.execPath, [npmCli, ...argv], step)
  : check(cwd, 'npm', argv, step);
const task = (dir, name, suffix = '') =>
  npm(dir, ['run', name], basename(dir) + '-' + name.replaceAll(':', '-') + suffix);
const refs = {};
function snapshot(index, name) {
  const root = resolve(args[index]);
  const rev = spec => run('git', ['rev-parse', '--verify', spec], root).toString().trim();
  const commit = rev('HEAD^{commit}');
  const tree = rev(commit + '^{tree}');
  const archive = join(out, name + '.tar');
  // A Windows checkout can use CRLF; npm rewrites a CRLF shebang on install.
  // Archive canonical LF so that the CLI also matches its packed bytes.
  run('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', '--output=' + archive, tree], root);
  const dir = join(out, name);
  mkdirSync(dir);
  run('tar', ['-xf', archive, '-C', dir]);
  refs[name] = { commit, tree };
  return dir;
}
const engine = snapshot(0, 'ReactiveMD');
const editor = snapshot(1, 'ReactiveMD-Editor');
const demo = snapshot(2, 'ReactiveMD-Demo');
if (!prepare) {
  const source = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(source(new URL(import.meta.url)),
    source(join(engine, 'scripts/verify-release-matrix.mjs')), 'Use the runner from the committed engine candidate');
}
const tools = { platform: process.platform, arch: process.arch, node: process.version, npm: npm(engine, ['--version'], 'npm').trim() };
if (!prepare) tools.rustc = run('rustc', ['--version'], engine).toString().trim();
const strict = ['--strict-peer-deps', '--no-legacy-peer-deps', '--no-force'];
const installCommand = ['npm', 'ci', ...strict].join(' ');
write(join(out, 'inputs.json'), { refs, tools, prepare, installCommand });

function install(dir, step, { lock = false, production = false } = {}) {
  if (lock) npm(dir, ['install', '--package-lock-only', '--ignore-scripts', ...strict], step + '-lock');
  const before = sha(readFileSync(join(dir, 'package-lock.json')));
  npm(dir, ['ci', ...strict, ...(production ? ['--omit=dev', '--ignore-scripts'] : [])], step + '-ci');
  assert.equal(sha(readFileSync(join(dir, 'package-lock.json'))), before, step + ': ci changed lock');
  npm(dir, ['ls', '--all'], step + '-ls');
}

// Verify every installed file, including lazy chunks, declarations, CSS,
// notices and the CLI. Only extract tarballs just produced by npm pack.
const inventories = new Map();
function rememberInventory(pkg, file) {
  const unpacked = join(out, 'unpacked', pkg.name);
  mkdirSync(unpacked, { recursive: true });
  for (const { path } of pkg.files) {
    assert.ok(!path.startsWith('/') && !path.includes('\\') && !path.includes(':')
      && !path.split('/').includes('..'), 'Unexpected packed path: ' + path);
  }
  run('tar', ['-xzf', file, '-C', unpacked]);
  inventories.set(pkg.name, pkg.files.map(({ path }) =>
    [path, sha(readFileSync(join(unpacked, 'package', path)))]));
}
const payloads = [];
function verifyPayloads(dir, items) {
  for (const { name } of items) {
    const entries = inventories.get(name);
    assert.ok(entries.length);
    for (const [path, digest] of entries) {
      const file = join(dir, 'node_modules', name, path);
      assert.ok(lstatSync(file).isFile(), 'Expected a regular file: ' + file);
      assert.equal(sha(readFileSync(file)), digest, 'Installed bytes changed: ' + file);
    }
    payloads.push({ consumer: basename(dir), name, files: entries.length,
      inventorySha256: sha(JSON.stringify(entries)) });
  }
  write(join(out, 'payloads.json'), payloads);
}
function pack(dir, name, notices = false) {
  if (notices) {
    const file = join(dir, 'THIRD_PARTY_NOTICES.md');
    const before = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    task(dir, 'notices');
    if (!prepare) assert.equal(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), before, name + ': stale notices');
  }
  const flags = ['pack', '--ignore-scripts', '--json'];
  const dry = JSON.parse(npm(dir, [...flags, '--dry-run'], name + '-dry'));
  const real = JSON.parse(npm(dir, [...flags, '--pack-destination', out], name + '-pack'));
  assert.deepEqual(real, dry, name + ': dry run and archive differ');
  const [pkg] = real;
  assert.equal(pkg.name, name);
  assert.equal(pkg.filename, name + '-' + pkg.version + '.tgz');
  const file = join(out, pkg.filename);
  const bytes = readFileSync(file);
  assert.equal(pkg.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'));
  rememberInventory(pkg, file);
  const sha256 = sha(bytes);
  return { name, version: pkg.version, file, sha256, integrity: pkg.integrity,
    vendor: 'vendor/' + name + '-' + pkg.version + '-' + sha256.slice(0, 12) + '.tgz' };
}
function pins(dir, section, items) {
  const file = join(dir, 'package.json');
  const pkg = read(file);
  for (const item of items) {
    assert.ok(pkg[section][item.name]?.startsWith('file:vendor/'), 'Unexpected dependency ' + item.name);
    const destination = join(dir, item.vendor);
    if (prepare) {
      copyFileSync(item.file, destination);
      pkg[section][item.name] = 'file:' + item.vendor;
    }
    assert.equal(pkg[section][item.name], 'file:' + item.vendor, item.name + ': stale pin');
    assert.equal(sha(readFileSync(destination)), item.sha256, item.name + ': stale vendor bytes');
  }
  if (prepare) write(file, pkg);
}

install(engine, 'engine');
task(engine, prepare ? 'build' : 'check');
const enginePkg = pack(engine, 'reactive-md', true);
pins(editor, 'devDependencies', [enginePkg]);
install(editor, 'editor', { lock: prepare });
task(editor, prepare ? 'build' : 'check');
const editorPkg = pack(editor, 'reactive-md-editor', true);
pins(demo, 'dependencies', [enginePkg, editorPkg]);

// Build the private test packages from the same committed examples, against
// the tarball (not the engine's source tree). Only dev tooling comes from
// the parent. Never rewrite historical archives or widen their peer ranges.
const staging = join(engine, 'artifacts', 'fixture-consumer');
mkdirSync(staging, { recursive: true });
copyFileSync(enginePkg.file, join(staging, basename(enginePkg.file)));
write(join(staging, 'package.json'), { private: true, type: 'module',
  dependencies: { 'reactive-md': 'file:' + basename(enginePkg.file) } });
install(staging, 'fixture-sdk', { lock: true, production: true });
const fixtures = ['game-2048-package', 'tetris-package', 'sci-fi-theme', 'p4-discount-selector'].map(example => {
  const dir = join(staging, example);
  cpSync(join(engine, 'examples', example), dir, { recursive: true });
  const pkg = read(join(dir, 'package.json'));
  assert.equal(pkg.private, true);
  assert.equal(pkg.peerDependencies['reactive-md'], enginePkg.version);
  if (example === 'sci-fi-theme') task(dir, 'typecheck');
  else if (example === 'p4-discount-selector') task(dir, 'check');
  else task(dir, prepare ? 'build' : 'test');
  return pack(dir, example === 'p4-discount-selector' ? 'reactive-md-discount-selector' : 'reactive-md-' + example);
});
pins(demo, 'devDependencies', fixtures);
install(demo, 'demo', { lock: prepare });
verifyPayloads(editor, [enginePkg]);
verifyPayloads(demo, [enginePkg, editorPkg, ...fixtures]);
const gate = join(engine, 'scripts', 'verify-consumer-candidates.mjs');
const report = JSON.parse(check(engine, process.execPath,
  [gate, enginePkg.file, editorPkg.file, editor, demo], 'consumer-gate'));
assert.deepEqual(report.incompatibleEnginePeers, []);
write(join(out, 'consumer-gate.json'), report);
const artifacts = [enginePkg, editorPkg, ...fixtures];
write(join(out, 'pins.json'), artifacts);

if (!prepare) {
  task(engine, 'compatibility:verify');

  // Use independent consumer installs for the public arithmetic example and
  // the function + plugin handoff. The latter exports the actual editor download.
  const selector = artifacts.find(item => item.name === 'reactive-md-discount-selector');
  for (const enhanced of [false, true]) {
    const name = enhanced ? 'p4-functions-selector' : 'p4-arithmetic';
    const project = join(out, name);
    check(engine, process.execPath, ['scripts/verify-p4-consumers.mjs', '--output', project,
      '--engine', enginePkg.file, '--editor', editorPkg.file,
      ...(enhanced ? ['--functions', '--selector', selector.file] : [])], name);
    const acceptance = read(join(project, 'consumer-result.json'));
    assert.equal(acceptance.status, 'verified');
    assert.deepEqual(Object.keys(acceptance.checks.browsers), ['chromium', 'firefox', 'webkit']);
    const expected = [enginePkg, editorPkg, ...(enhanced ? [selector] : [])];
    for (const item of expected) assert.equal(acceptance.packages[item.name].sha256, item.sha256);
    verifyPayloads(project, expected);
  }
  env.PLAYWRIGHT_CHANNEL = 'chromium';
  for (const name of ['test:streaming:browser', 'test:static-embed:browser', 'test:preset-scaffold']) task(engine, name);
  delete env.PLAYWRIGHT_CHANNEL;
  const production = join(out, 'production');
  mkdirSync(production);
  const { react, 'react-dom': reactDOM } = read(join(engine, 'package.json')).devDependencies;
  copyFileSync(enginePkg.file, join(production, basename(enginePkg.file)));
  write(join(production, 'package.json'), { private: true, type: 'module', dependencies: {
    'reactive-md': 'file:' + basename(enginePkg.file), react, 'react-dom': reactDOM,
  } });
  install(production, 'production', { lock: true, production: true });
  verifyPayloads(production, [enginePkg]);
  const cli = join(production, 'node_modules/reactive-md/bin/reactive-md.mjs');
  assert.equal(check(production, process.execPath, [cli, '--version'], 'installed-cli').trim(), enginePkg.version);
  check(engine, process.execPath, ['scripts/verify-packed-plots.mjs', production], 'installed-plots');

  npm(demo, ['test', '--', '--maxWorkers=2'], 'demo-test');
  for (const name of ['build', 'test:compiler-matrix', 'test:runtime-extensions',
    'test:browser:smoke', 'test:compiler-v3', 'test:editor-v3']) task(demo, name);

  // Do not let self-references in the engine checkout hide a broken archive.
  // These tests run outside it, resolving every package import from the Demo.
  const harness = join(demo, '.release-check');
  for (const path of ['scripts/verify-v2-hydration-browser.mjs', 'scripts/verify-pdf.mjs',
    'tests/browser/v2-hydration-fixture.tsx', 'tests/browser/v2-hydration-input.mjs']) {
    mkdirSync(dirname(join(harness, path)), { recursive: true });
    copyFileSync(join(engine, path), join(harness, path));
  }
  check(harness, process.execPath, ['scripts/verify-pdf.mjs'], 'installed-pdf');
  env.RMD_V3_CONSUMER = demo;
  task(engine, 'test:compiler-v3');
  for (const browser of ['chromium', 'firefox', 'webkit']) {
    env.PLAYWRIGHT_ENGINE = browser;
    task(engine, 'test:compiler-v3:browser', '-' + browser);
    task(engine, 'test:offline-ir', '-' + browser);
    check(harness, process.execPath, ['scripts/verify-v2-hydration-browser.mjs'], 'installed-hydration-' + browser);
  }
}
const result = { mode: prepare ? 'staged-only' : 'verified', refs, tools, installCommand, artifacts, payloads, passed, evidence: out };
if (!prepare) {
  // Publish only the exact installed archive. Keep private machine paths and
  // raw logs in the local evidence directory, outside the upload directory.
  const { name, version, file, sha256, integrity } = enginePkg;
  const commit = refs.ReactiveMD.commit;
  const verification = {
    name, version, filename: basename(file), sha256, integrity, checks: passed,
    matrix: { mode: result.mode, refs, installCommand, tools,
      digests: Object.fromEntries(artifacts.map(item => [item.name, item.sha256])) },
  };
  verifyMatrixEvidence(verification, commit, read(join(engine, 'docs/compatibility/compatibility-manifest.json')));
  const upload = join(out, 'release-package');
  mkdirSync(upload);
  copyFileSync(file, join(upload, verification.filename));
  write(join(upload, 'package-verification.json'), verification);
  // All source snapshots are the committed Git trees, not working directories.
  write(join(upload, 'release-manifest.json'), {
    version, commit, dirty: false, sha256, integrity, node: tools.node, verifiedAt: new Date().toISOString(),
  });
}
write(join(out, 'result.json'), result);
console.log(result.mode, out);

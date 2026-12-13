// Run against trusted local checkouts. Only committed snapshots are built.
// node scripts/verify-release-matrix.mjs . ../ReactiveMD-Editor ../ReactiveMD-Demo
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const roots = process.argv.slice(2).map(path => resolve(path));
assert.equal(roots.length, 3, 'Expected engine, editor and Demo checkout directories');
const out = mkdtempSync(join(tmpdir(), 'rmd-release-'));
console.log('Local evidence:', out);
const env = { ...process.env, NO_COLOR: '1', npm_config_audit: 'false', npm_config_fund: 'false' };
delete env.DEMO_URL; // Browser fixtures must run locally.
const npmCli = process.env.npm_execpath || (process.platform === 'win32'
  ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined);
const options = { windowsHide: true, maxBuffer: 32 * 1024 * 1024, env };
const sha = data => createHash('sha256').update(data).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const run = (bin, args, cwd) => execFileSync(bin, args, { ...options, cwd });
const npm = (cwd, args, step, expectedFailure) => {
  const execution = spawnSync(npmCli ? process.execPath : 'npm', npmCli ? [npmCli, ...args] : args,
    { ...options, cwd, encoding: 'utf8' });
  if (execution.error) throw execution.error;
  const log = execution.stdout + '\n' + execution.stderr;
  writeFileSync(join(out, step + '.log'), log);
  if (expectedFailure) {
    assert.notEqual(execution.status, 0, step + ': unexpected success; review the compatibility fixture');
    assert.match(log, expectedFailure, step + ': unexpected failure; see log');
  } else {
    assert.equal(execution.status, 0, step + ': ' + log.slice(-1800));
  }
  console.log(expectedFailure ? 'EXPECTED BLOCK' : 'PASS', step);
  return execution.stdout;
};

const refs = roots.map((path, i) => {
  const rev = spec => run('git', ['rev-parse', '--verify', spec], path).toString().trim();
  const commit = rev('HEAD^{commit}');
  const tree = rev(commit + '^{tree}');
  const archive = join(out, i + '.tar');
  run('git', ['archive', '--format=tar', '--output=' + archive, tree], path);
  return { commit, tree, archive };
});
const [engine, editor, legacy, strict] = ['engine', 'editor', 'legacy', 'strict'].map((name, index) => {
  const directory = join(out, name);
  mkdirSync(directory);
  run('tar', ['-xf', refs[Math.min(index, 2)].archive, '-C', directory]);
  return directory;
});
write(join(out, 'inputs.json'), { refs, node: process.version, npm: npm(engine, ['--version'], 'npm').trim() });
const pack = (cwd, name) => {
  npm(cwd, ['run', 'notices'], name + '-notices');
  const args = ['pack', '--ignore-scripts', '--json'];
  const dry = JSON.parse(npm(cwd, [...args, '--dry-run'], name + '-dry'));
  const real = JSON.parse(npm(cwd, [...args, '--pack-destination', out], name + '-pack'));
  assert.deepEqual(real, dry, name + ': dry run and archive differ');
  const [pkg] = real;
  assert.equal(pkg.name, name);
  assert.equal(pkg.filename, name + '-' + pkg.version + '.tgz');
  const file = join(out, pkg.filename);
  const bytes = readFileSync(file);
  assert.equal(pkg.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'));
  return { name, version: pkg.version, file, sha256: sha(bytes) };
};
function pin(directory, section, items) {
  const file = join(directory, 'package.json');
  const pkg = read(file);
  for (const { name, version, file: archive, sha256 } of items) {
    assert.ok(pkg[section][name]?.startsWith('file:vendor/'), 'Unexpected pin: ' + name);
    const relative = 'vendor/' + name + '-' + version + '-' + sha256.slice(0, 12) + '.tgz';
    copyFileSync(archive, join(directory, relative));
    pkg[section][name] = 'file:' + relative;
  }
  write(file, pkg);
}
function install(directory, step, flag) {
  npm(directory, ['install', '--package-lock-only', '--ignore-scripts', flag], step + '-lock');
  if (directory === legacy) {
    npm(directory, ['ci', '--strict-peer-deps', '--dry-run', '--ignore-scripts'],
      'legacy-unmodified-strict', /ERESOLVE[\s\S]*peer reactive-md@"\^0\.8\.0/);
  }
  npm(directory, ['ci', flag], step + '-ci');
}

npm(engine, ['ci'], 'engine-ci');
npm(engine, ['run', 'build'], 'engine-build');
const enginePkg = pack(engine, 'reactive-md');
assert.equal(enginePkg.version, '0.10.1', 'Revalidate the peer trial before targeting a new engine');
pin(editor, 'devDependencies', [enginePkg]);
install(editor, 'editor', '--strict-peer-deps');
npm(editor, ['run', 'check'], 'editor-check');
const editorPkg = pack(editor, 'reactive-md-editor');
const gate = join(engine, 'scripts', 'verify-consumer-candidates.mjs');
copyFileSync(new URL('./verify-consumer-candidates.mjs', import.meta.url), gate);
for (const directory of [legacy, strict]) pin(directory, 'dependencies', [enginePkg, editorPkg]);

// These are private historical test distributions. Never widen their claimed
// compatibility or overwrite their originals. Audit every non-manifest byte.
const fixtures = [
  ['reactive-md-game-2048-package', '0.1.0', '^0.8.0-next.0', 'ce931218c31795a634b149a7d30304724f332d88294652dc7c18fe74a8c0b078'],
  ['reactive-md-tetris-package', '0.1.0', '^0.8.0-next.0', 'fc1fa620038f94ab00994f253dae2f38fe18e825e94de0e57483d17334fe1429'],
  ['reactive-md-sci-fi-theme', '1.0.0', '^0.8.0', '525cab7ab93fda6331e8fd5260c2c85aec5935559032bc951ad0ed827f7d4277'],
];
function verify(directory, step) {
  const command = [gate, enginePkg.file, editorPkg.file, editor, directory];
  const check = spawnSync(process.execPath, command, { ...options, encoding: 'utf8' });
  if (check.error) throw check.error;
  assert.equal(check.status, directory === legacy ? 2 : 0, check.stderr || check.stdout);
  const report = JSON.parse(check.stdout);
  const expected = directory === legacy ? fixtures.map(([name, , range]) => ({
    consumer: 'reactive-md-demo', path: 'node_modules/' + name, requires: range, installed: enginePkg.version,
  })) : [];
  assert.deepEqual(new Set(report.incompatibleEnginePeers), new Set(expected));
  write(join(out, step + '-gate.json'), report);
  for (const task of ['test', 'build', 'test:compiler-matrix', 'test:runtime-extensions',
    ...(directory === legacy ? ['test:browser:smoke', 'test:compiler-v3', 'test:editor-v3'] : [])]) {
    // Bound parallel VM startup on laptops; retain the original test timeouts.
    const args = task === 'test' ? ['test', '--', '--maxWorkers=2'] : ['run', task];
    npm(directory, args, step + '-' + task.replaceAll(':', '-'));
  }
}

install(legacy, 'legacy', '--legacy-peer-deps');
verify(legacy, 'legacy');
const files = archive => run('tar', ['-tf', archive]).toString().split(/\r?\n/)
  .filter(path => path && !path.endsWith('/')).sort();
const extract = (archive, path) => run('tar', ['-xOf', archive, path]);
const trial = fixtures.map(([name, version, range, original]) => {
  const old = join(legacy, 'vendor', name + '-' + version + '-' + original.slice(0, 12) + '.tgz');
  assert.equal(sha(readFileSync(old)), original, 'Unknown fixture: ' + name);
  const root = join(out, name);
  mkdirSync(root);
  const staging = join(root, 'package');
  cpSync(join(legacy, 'node_modules', name), staging, { recursive: true });
  const source = extract(old, 'package/package.json').toString('utf8');
  const expected = JSON.parse(source);
  assert.equal(expected.name, name);
  assert.equal(expected.version, version);
  assert.equal(expected.private, true);
  assert.equal(expected.peerDependencies['reactive-md'], range);
  expected.peerDependencies['reactive-md'] = enginePkg.version;
  const updated = source.replace('"reactive-md": "' + range + '"', '"reactive-md": "' + enginePkg.version + '"');
  assert.deepEqual(JSON.parse(updated), expected);
  writeFileSync(join(staging, 'package.json'), updated);
  const file = join(root, 'trial.tgz');
  run('tar', ['-czf', file, '-C', root, 'package']);
  const entries = files(old);
  assert.deepEqual(files(file), entries);
  assert.deepEqual(JSON.parse(extract(file, 'package/package.json').toString()), expected);
  for (const path of entries) {
    if (path !== 'package/package.json') assert.equal(sha(extract(old, path)), sha(extract(file, path)), path);
  }
  return { name, version, file, original, sha256: sha(readFileSync(file)), unchanged: entries.length - 1 };
});
write(join(out, 'peer-trial.json'), trial);
pin(strict, 'devDependencies', trial);
install(strict, 'strict', '--strict-peer-deps');
// Preserve the original assertion on the legacy track. Demonstrate why the
// literal cannot apply to both tracks before adapting only this assertion.
const assertion = join(strict, 'tests', 'installed-tetris.test.ts');
const before = readFileSync(assertion, 'utf8');
const old = "expect(metadata.peerDependencies['reactive-md']).toBe('^0.8.0-next.0');";
assert.equal(before.split(old).length, 2);
npm(strict, ['test', '--', 'tests/installed-tetris.test.ts'], 'strict-old-expectation',
  /expected ['"]0\.10\.1['"] to be ['"]\^0\.8\.0-next\.0['"]/);
writeFileSync(assertion, before.replace(old, old.replace('^0.8.0-next.0', enginePkg.version)));
verify(strict, 'strict');
const result = { refs, engine: enginePkg, editor: editorPkg, legacyStrictInstall: 'blocked-by-fixtures',
  legacyCompatibility: 'passed', exactVersionTrial: 'passed', evidence: out };
write(join(out, 'result.json'), result);
console.log(JSON.stringify(result, null, 2));

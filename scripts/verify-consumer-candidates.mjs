// Run after building the engine SDK, packing both candidates, and installing
// the consumers. This is read-only: no npm install, publication or deployment.
// node scripts/verify-consumer-candidates.mjs <engine.tgz> <editor.tgz> <Editor dir> <Demo dir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { localVersionSatisfies, LOCAL_ENGINE_VERSION } from 'reactive-md/sdk';

const args = process.argv.slice(2);
assert.equal(args.length, 4, 'Expected <engine.tgz> <editor.tgz> <Editor dir> <Demo dir>');
const [engineFile, editorFile, editor, demo] = args.map(path => resolve(path));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sha512 = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const unpack = (file, entry) => execFileSync('tar', ['-xOf', file, 'package/' + entry],
  { windowsHide: true, maxBuffer: 32 * 1024 * 1024 });

function candidate(file, name, version, entries) {
  assert.ok(lstatSync(file).isFile(), 'Expected a local tarball: ' + file);
  const bytes = readFileSync(file);
  const digest = sha256(bytes);
  const manifest = JSON.parse(unpack(file, 'package.json').toString('utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version);
  const files = new Map();
  for (const entry of entries) {
    const value = manifest.exports[entry];
    const path = typeof value === 'string' ? value : value?.import;
    const entryPath = name === 'reactive-md-sci-fi-theme' || entry === './styles.css'
      ? /^\.\/src\/[\w./-]+$/ : /^\.\/dist(?:-library)?\/[\w./-]+$/;
    assert.ok(typeof path === 'string' && entryPath.test(path)
      && !path.split('/').includes('..'), name + ' missing entry: ' + entry);
    files.set(path, sha256(unpack(file, path.slice(2))));
  }
  return { name, version, files, sha256: digest, integrity: sha512(bytes),
    vendor: 'vendor/' + name + '-' + version + '-' + digest.slice(0, 12) + '.tgz' };
}

const engine = candidate(engineFile, 'reactive-md', LOCAL_ENGINE_VERSION, ['./compiler', './compiler/v3.wasm', './sdk']);
const editorPackage = candidate(editorFile, 'reactive-md-editor', json(join(editor, 'package.json')).version,
  ['.', './codemirror']);

function fixture(name) {
  const spec = json(join(demo, 'package.json')).devDependencies[name];
  assert.match(spec, /^file:vendor\/[\w.-]+\.tgz$/);
  const archive = join(demo, spec.slice('file:'.length));
  const metadata = JSON.parse(unpack(archive, 'package.json'));
  assert.equal(metadata.name, name);
  assert.equal(metadata.private, true);
  assert.equal(metadata.peerDependencies[engine.name], engine.version);
  const entries = name === 'reactive-md-discount-selector' ? ['.', './react'] : ['.', './styles.css'];
  return candidate(archive, name, metadata.version, entries);
}
const fixtures = ['reactive-md-game-2048-package', 'reactive-md-tetris-package', 'reactive-md-sci-fi-theme',
  'reactive-md-discount-selector'].map(fixture);
const editorManifest = JSON.parse(unpack(editorFile, 'package.json'));
assert.equal(editorManifest.devDependencies[engine.name], 'file:' + engine.vendor);
assert.equal(editorManifest.peerDependencies[engine.name], json(join(editor, 'package.json')).peerDependencies[engine.name]);
assert.ok(localVersionSatisfies(engine.version, editorManifest.peerDependencies[engine.name]));
const peers = [];
const checks = [];
function consumer(directory, expectedName, dependencies) {
  const pkg = json(join(directory, 'package.json'));
  assert.equal(pkg.name, expectedName);
  const lock = json(join(directory, 'package-lock.json')).packages;
  const installed = json(join(directory, 'node_modules', '.package-lock.json')).packages;
  for (const [section, item] of dependencies) {
    const spec = 'file:' + item.vendor;
    const module = 'node_modules/' + item.name;
    assert.equal(pkg[section]?.[item.name], spec, expectedName + ' manifest: ' + item.name);
    assert.equal(lock[''][section]?.[item.name], spec, expectedName + ' root lock: ' + item.name);
    for (const tree of [lock, installed]) {
      const matches = Object.keys(tree).filter(key => key === module || key.endsWith('/' + module));
      assert.deepEqual(matches, [module], expectedName + ' must use one ' + item.name + ' instance');
      assert.equal(tree[module].resolved, spec);
      assert.equal(tree[module].version, item.version);
      assert.equal(tree[module].integrity, item.integrity);
    }
    const vendor = join(directory, item.vendor);
    assert.ok(lstatSync(vendor).isFile());
    assert.equal(sha256(readFileSync(vendor)), item.sha256);
    const manifest = json(join(directory, module, 'package.json'));
    assert.equal(manifest.name, item.name);
    assert.equal(manifest.version, item.version);
    assert.deepEqual(manifest.peerDependencies, lock[module].peerDependencies);
    assert.deepEqual(manifest.peerDependencies, installed[module].peerDependencies);
    for (const [path, digest] of item.files) {
      assert.equal(sha256(readFileSync(join(directory, module, path))), digest, expectedName + ' stale entry: ' + path);
    }
    checks.push({ consumer: expectedName, package: item.name, version: item.version, sha256: item.sha256 });
  }
  for (const [path, metadata] of Object.entries(lock)) {
    const range = metadata.peerDependencies?.[engine.name];
    if (path && range && !localVersionSatisfies(engine.version, range)) {
      peers.push({ consumer: expectedName, path, requires: range, installed: engine.version });
    }
  }
}
consumer(editor, 'reactive-md-editor', [['devDependencies', engine]]);
consumer(demo, 'reactive-md-demo', [['dependencies', engine], ['dependencies', editorPackage],
  ...fixtures.map(item => ['devDependencies', item])]);
console.log(JSON.stringify({ checks, incompatibleEnginePeers: peers }, null, 2));
// Distinguish stale bytes (assertion failure) from exact, tested candidates
// whose peer declarations still prevent a clean, strict installation.
if (peers.length) process.exitCode = 2;

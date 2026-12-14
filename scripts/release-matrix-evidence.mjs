import assert from 'node:assert/strict';

// This list is deliberately independent of the runner: an accidentally
// skipped task cannot certify itself by emitting a shorter successful run.
export function verifyMatrixEvidence(verification, commit, compatibility) {
  const { matrix, checks } = verification;
  assert.equal(matrix.mode, 'verified', 'A staged preparation is not an acceptance run');
  assert.equal(matrix.installCommand, 'npm ci --strict-peer-deps --no-legacy-peer-deps --no-force');
  for (const name of ['ReactiveMD', 'ReactiveMD-Editor', 'ReactiveMD-Demo']) {
    assert.match(matrix.refs[name].commit, /^[0-9a-f]{40}$/);
    assert.match(matrix.refs[name].tree, /^[0-9a-f]{40}$/);
  }
  assert.equal(matrix.refs.ReactiveMD.commit, commit);
  assert.equal(compatibility.engine.version, verification.version);
  for (const { package: name, version, sha256 } of Object.values(compatibility.demo.candidates)) {
    assert.equal(matrix.digests[name], sha256, name + ': candidate is not the one pinned in source');
    if (name === 'reactive-md') {
      assert.equal(version, verification.version);
      assert.equal(sha256, verification.sha256);
    }
  }
  for (const name of ['reactive-md', 'reactive-md-editor', 'reactive-md-game-2048-package',
    'reactive-md-tetris-package', 'reactive-md-sci-fi-theme', 'reactive-md-discount-selector']) {
    assert.match(matrix.digests[name], /^[0-9a-f]{64}$/);
  }
  const required = [
    'npm', 'engine-ci', 'engine-ls', 'ReactiveMD-check', 'ReactiveMD-notices',
    'reactive-md-dry', 'reactive-md-pack', 'editor-ci', 'editor-ls', 'ReactiveMD-Editor-check',
    'ReactiveMD-Editor-notices', 'reactive-md-editor-dry', 'reactive-md-editor-pack',
    'fixture-sdk-lock', 'fixture-sdk-ci', 'fixture-sdk-ls',
    ...['game-2048-package', 'tetris-package', 'sci-fi-theme'].flatMap(name => [
      name + (name === 'sci-fi-theme' ? '-typecheck' : '-test'),
      'reactive-md-' + name + '-dry', 'reactive-md-' + name + '-pack',
    ]),
    'p4-discount-selector-check', 'reactive-md-discount-selector-dry', 'reactive-md-discount-selector-pack',
    'demo-ci', 'demo-ls', 'consumer-gate', 'ReactiveMD-compatibility-verify',
    'p4-arithmetic', 'p4-functions-selector',
    'ReactiveMD-test-streaming-browser', 'ReactiveMD-test-static-embed-browser',
    'ReactiveMD-test-preset-scaffold', 'production-lock', 'production-ci', 'production-ls',
    'installed-cli', 'installed-plots', 'demo-test', 'ReactiveMD-Demo-build',
    'ReactiveMD-Demo-test-compiler-matrix', 'ReactiveMD-Demo-test-runtime-extensions',
    'ReactiveMD-Demo-test-browser-smoke', 'ReactiveMD-Demo-test-compiler-v3', 'ReactiveMD-Demo-test-editor-v3',
    'installed-pdf', 'ReactiveMD-test-compiler-v3',
    ...['chromium', 'firefox', 'webkit'].flatMap(browser => [
      'ReactiveMD-test-compiler-v3-browser-' + browser, 'ReactiveMD-test-offline-ir-' + browser,
      'installed-hydration-' + browser,
    ]),
  ];
  assert.ok(Array.isArray(checks));
  for (const step of required) assert.ok(checks.includes(step), 'Missing acceptance step: ' + step);
}

// Verify opportunity on the literal 51,045-unit Demo source. This measures
// reach, not wall time: an incremental route may skip both candidates.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createCandidate } from './candidate.mjs';
import { analyzeResult, createLocalCompileSession, createLocalConfig, lab }
  from '../../artifacts/p4-rust/experiment-host.mjs';

const out = 'artifacts/p4-rust/';
const input = process.argv[2] ?? out + 'complex.md';
const source = readFileSync(input, 'utf8').replaceAll('\r\n', '\n');
const digest = createHash('sha256').update(source).digest('hex');
assert.equal(source.length, 51_045);
assert.equal(digest, 'cc2fa5224cd4265b3e3b00869a09381e8e157513c3ec9de18aeec48c174120e6');
const module = new WebAssembly.Module(readFileSync(out + 'experiments.wasm'));
const wrong = new WebAssembly.Module(readFileSync('compiler-v3/prebuilt.wasm'));
const options = {
  strict: true, markdownBreaks: true,
  config: createLocalConfig({ themes: [{
    fonts: { display: 'Bahnschrift', telemetry: 'Consolas' },
    id: 'reactive-md/theme-sci-fi', name: 'sci-fi', protocol: 'reactive-md-theme-1',
    version: '1.0.0', colorSchemes: ['light', 'dark'],
    css: ['tokens', 'components', 'notch'].map(part => ({
      id: 'reactive-md/theme-sci-fi.' + part + '.css',
      css: readFileSync('examples/sci-fi-theme/src/' + part + '.css', 'utf8').replaceAll('\r\n', '\n'),
    })),
  }] }),
};
const revised = source.replace('Visible sample q', 'Visible sample qa');
assert.notEqual(revised, source);

function run(session, text, stats) {
  const result = session.compileShared(text, options, 'final', true);
  assert.ok(result.ok, JSON.stringify(result.diagnostics.slice(0, 2)));
  if (stats) stats.compileHits = lab.hits;
  return structuredClone({ result, analysis: analyzeResult(text, options, result) });
}
function fresh(text) {
  const session = createLocalCompileSession({ backend: 'v2' });
  try { return run(session, text); } finally { session.dispose(); }
}

const expected = { open: fresh(source), edit: fresh(revised) };
const rows = [];
for (const lane of ['r1', 'r2']) {
  for (const [mode, binary] of [['control'], ['candidate', module], ['mismatch', wrong]]) {
    const parser = binary && createCandidate(binary);
    const session = createLocalCompileSession();
    try {
      for (const [action, text] of [['open', source], ['edit', revised], ['undo', source]]) {
        lab.reset(lane, parser);
        const counts = {};
        const actual = run(session, text, counts);
        assert.deepStrictEqual(actual, expected[action === 'undo' ? 'open' : action], lane + '/' + mode + '/' + action);
        const { backend, route } = session.stats;
        assert.equal(backend, 'v3');
        if (mode !== 'candidate') assert.equal(lab.hits, 0);
        rows.push({ lane, mode, action, route, ...counts, analysisHits: lab.hits - counts.compileHits,
          ...parser?.stats() });
      }
    } finally { session.dispose(); }
  }
}
const summary = { comparisons: rows.length, candidates: rows.filter(r => r.mode === 'candidate') };
writeFileSync(out + 'demo-source.json', JSON.stringify({ node: process.version, digest, summary, rows }) + '\n');
console.log(JSON.stringify(summary));

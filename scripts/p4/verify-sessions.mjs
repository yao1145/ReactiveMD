import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { cases, fixture } from './corpus.mjs';
import * as host from '../../artifacts/p4-rust/experiment-host.mjs';
import { createCandidate } from './candidate.mjs';

const binary = readFileSync('artifacts/p4-rust/experiments.wasm');
const candidate = createCandidate(new WebAssembly.Module(binary));
const invalid = createCandidate(new WebAssembly.Module(readFileSync('compiler-v3/prebuilt.wasm')));
const reports = [];
const smoke = process.argv.includes('--verify');
function snapshot(session, source, options) {
  const result = session.compileShared(source, options, 'final', true);
  const analysis = host.analyzeResult(source, options, result);
  const values = [];
  if (result.ok) {
    const runtime = host.createLocalRuntime(result.document);
    try {
      for (const { rate } of fixture.values) {
        const errors = runtime.setParameter('rate', rate);
        const total = result.document.computations?.total ? runtime.evaluate('total') : undefined;
        const expressions = [];
        function visit(nodes) {
          for (const node of nodes) {
            if (node.type === 'interpolation') {
              try { expressions.push(runtime.evaluate(node.value)); }
              catch (error) { expressions.push({ error: error.code ?? error.message }); }
            }
            if (node.children) visit(node.children);
          }
        }
        visit(result.document.nodes);
        values.push({ errors, total, expressions });
      }
    } finally { runtime.dispose(); }
  }
  return structuredClone({ result, analysis, values });
}
function cold(backend, source, options) {
  const session = host.createLocalCompileSession({ backend });
  try {
    assert.equal(session.stats.backend, backend);
    return snapshot(session, source, options);
  } finally { session.dispose(); }
}
for (const { name, options, rows } of cases) {
  if (smoke && !['slots', 'selector', 'plugin-price'].includes(name)) continue;
  for (const strict of [true, false]) {
    const config = { ...options, strict };
    host.lab.reset();
    console.log('Checking', name, strict ? 'strict' : 'tolerant', rows.length);
    const expected = rows.map(({ source }, i) => {
      if (process.env.RMD_P4_PROGRESS) console.log('oracle', i);
      return cold('v2', source, config);
    });
    const policyRefusal = options.documentExpressions && !strict && !expected[0].result.ok;
    if (policyRefusal) {
      assert.ok(expected.every(r => !r.result.ok && r.result.diagnostics[0]?.messageKey === 'local.options.invalid.document-expressions'));
    } else if (['multi', 'plugin-price', 'repeated-calls', 'single'].includes(name)) {
      const first = expected[0];
      assert.ok(first.result.ok, JSON.stringify(first.result.diagnostics.slice(0, 2)));
      assert.deepEqual(first.values.map(set => name === 'single' ? set.expressions.at(-1) : set.total), [170, 160]);
    }
    if (name === 'slots' && strict) {
      for (const [i, sample] of fixture.calls.entries()) {
        if (!sample.error) continue;
        const base = rows[i].source.indexOf(sample.expression);
        assert.ok(expected[i].result.diagnostics.some(d => d.code === sample.error &&
          d.range.start === base + sample.range[0] && d.range.end === base + sample.range[1]), sample.expression);
      }
    }
    for (const lane of ['r1', 'r2']) {
      for (const [variant, parser] of [['control', undefined], ['rust', candidate], ['abi', invalid]]) {
        host.lab.reset(lane, parser);
        const session = host.createLocalCompileSession({ backend: 'v3' });
        const routes = {};
        const revisions = [];
        try {
          for (const [i, { source, kind }] of rows.entries()) {
            const key = [name, strict, lane, variant, i, kind].join('/');
            if (process.env.RMD_P4_PROGRESS) console.log(key);
            assert.deepStrictEqual(cold('v3', source, config), expected[i], key + ' cold');
            const result = snapshot(session, source, config);
            assert.deepStrictEqual(result, expected[i], key + ' edit');
            const { route, semanticTasks, reusedBlocks, sessionReason, backend } = session.stats;
            assert.equal(backend, 'v3', key);
            routes[route] = (routes[route] ?? 0) + 1;
            revisions.push({ kind, route, semanticTasks, reusedBlocks, sessionReason, ok: result.result.ok });
          }
        } finally { session.dispose(); }
        const details = parser?.stats().counts;
        if (variant === 'abi') assert.equal(host.lab.hits, 0);
        reports.push({ lane, variant, name, strict, policyRefusal: !!policyRefusal, routes, hits: host.lab.hits, details, revisions });
      }
    }
  }
}
for (const lane of ['r1','r2']) assert.ok(reports.some(r => r.lane === lane && r.hits > 0));
const comparisons = reports.reduce((sum,r) => sum + 2*r.revisions.length, 0);
if (!smoke) writeFileSync('artifacts/p4-rust/sessions.json', JSON.stringify({ comparisons, reports }, null, 2) + '\n');
console.log(JSON.stringify({ comparisons, counts: Object.fromEntries(['r1','r2'].map(lane =>
  [lane, reports.filter(r => r.lane === lane).reduce((sum, r) => sum+r.hits, 0)])) }));

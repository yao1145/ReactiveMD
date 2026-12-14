import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createLocalRuntime, compileLocal, updateLocalRuntime } from 'reactive-md';
import { analyzeLocalSource } from 'reactive-md/authoring';
import { createCompilerV2CompileSession } from 'reactive-md/compiler/session';
import { createCompilerV3Session } from 'reactive-md/compiler/v3';
import { LocalDocumentView, createReactHost } from 'reactive-md/react';
import { discountSelector } from 'reactive-md-discount-selector';
import { discountSelectorReact } from 'reactive-md-discount-selector/react';
import { edits, host, options, sequence } from './shared.mjs';

export function oracle(source, settings = options) {
  const js = createCompilerV2CompileSession();
  try {
    const result = js.compile(source, settings, 'final');
    const analysis = analyzeLocalSource(source, settings,
      { ...(result.ok ? { document: result.document } : {}), diagnostics: false });
    return { result, analysis };
  } finally { js.dispose(); }
}

export function check() {
  const outcomes = [];
  assert.deepEqual(JSON.parse(JSON.stringify(discountSelector)), discountSelector);
  assert.deepEqual(structuredClone(host.config), host.config);
  assert.equal(createReactHost({ components: [discountSelectorReact] }).config.registry
    .some(item => item.id === discountSelector.id), true);

  for (const strict of [true, false]) {
    const settings = { ...options, strict };
    const session = createCompilerV3Session();
    try {
      for (const [name, source] of sequence) {
        const fresh = createCompilerV3Session();
        try {
          const { result, analysis } = oracle(source, settings);
          for (const instance of [fresh, session]) {
            const actual = instance.compileShared(source, settings, 'final', true);
            assert.deepStrictEqual(actual, result, name + ': projected JS/Wasm result');
            assert.deepStrictEqual(analyzeLocalSource(source, settings, {
              ...(actual.ok ? { document: actual.document } : {}), diagnostics: false,
            }), analysis, name + ': authoring');
          }
          if (name === 'complete') {
            const attrs = analysis.tokens.filter(token => token.kind === 'attribute')
              .map(({ range }) => source.slice(range.start, range.end));
            assert.deepEqual(attrs.slice(-4), ['bind', 'label', 'state-key', 'initial']);
          }
          if (name === 'open' && strict) {
            assert.equal(result.ok, false);
            assert.ok(result.diagnostics.some(d => d.code === 'local.tag.unclosed'));
          }
          outcomes.push({ strict, name, ok: result.ok, cold: fresh.stats.route, session: session.stats.route,
            codes: result.diagnostics.map(item => item.code) });
        } finally { fresh.dispose(); }
      }
    } finally { session.dispose(); }
  }

  for (const bad of ['state-key="bad key"', 'unknown="2"', '']) {
    const source = edits.single.replace('state-key="quote"', bad);
    const result = compileLocal(source, options);
    assert.equal(result.ok, false, bad);
    assert.ok(result.diagnostics.some(d => d.severity === 'error' && d.range.start >= 0 && d.range.end <= source.length));
  }
  const source = edits.single;
  const missing = compileLocal(source, { strict: true });
  assert.equal(missing.ok, false);
  assert.ok(missing.diagnostics.some(d => d.message.includes('discount-selector')));
  const result = compileLocal(source, options);
  assert.ok(result.ok);
  const runtime = createLocalRuntime(result.document, { documentId: 'quote-a' });
  try {
    const markup = renderToString(createElement(LocalDocumentView, {
      document: result.document, runtime, reactConfig: host.reactConfig, stableComponentKeys: true, staticFirst: true,
    }));
    assert.match(markup, /data-discount-static/);
    assert.match(markup, /170/);
    assert.doesNotMatch(markup, /data-discount-changes/);
    assert.equal(runtime.evaluate('total'), 170);
    const node = result.document.nodes.find(entry => entry.name === 'discount-selector');
    assert.deepEqual(runtime.set(node, 20), []);
    assert.equal(runtime.evaluate('total'), 160);
    const changed = compileLocal(edits.prefix, options);
    assert.ok(changed.ok);
    assert.ok(updateLocalRuntime(runtime, changed.document).ok);
    assert.equal(runtime.evaluate('total'), 160);
    return { markup, outcomes, missing: missing.diagnostics.map(d => d.code) };
  } finally { runtime.dispose(); }
}

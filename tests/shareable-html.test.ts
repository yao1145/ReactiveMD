import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { captureLocalMacroState, createLocalStateFile, LOCAL_STATE_FORMAT, serializeLocalState } from '../src/local/runtime/state';
import { createLocalRuntime, restoreLocalRuntimeValues } from '../src/local/runtime/runtime';
import type { LocalNode } from '../src/local/types';
import { createShareableHtml, escapeInlineScript, resolveLocalStateBaseline, serializeForScript } from '../src/shareable';
import { parseMountPayload } from '../src/standalone/payload';
import { prepareStandaloneDocument } from '../src/standalone/prepare';

function findComponent(nodes: LocalNode[], name: string): LocalNode {
  for (const node of nodes) {
    if (node.type === 'component' && node.name === name) return node;
    const found = findComponent(node.children ?? [], name);
    if (found) return found;
  }
  throw new Error(`Missing component ${name}`);
}

function fixture() {
  const result = compileLocal([
    '<panel title="Settings">',
    '<slider bind="people" label="People" initial="2" min="1" max="20">',
    '</panel>',
    '',
    'There are {{ people }} people.',
  ].join('\n'));
  if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join('; '));
  const runtime = createLocalRuntime(result.document);
  runtime.set(findComponent(result.document.nodes, 'slider'), 7);
  const file = createLocalStateFile(result.document, runtime.snapshot().state, {
    name: 'test', version: '1.0.0',
  });
  return { document: result.document, runtime, file };
}

describe('shareable HTML envelope', () => {
  it('keeps a range ordered when resetting an exported macro with a private endpoint', () => {
    const source = [
      '<!-- reactive-md: local-draft-4 + macros -->',
      '<macro name="interval" outputs="lo">',
      '<panel title="Range">',
      '<range-slider label="Interval" min="0" max="10" bind-start="lo" initial-start="1" initial-end="3">',
      '</panel>',
      '</macro>',
      '<use macro="interval" bind-lo="lo">',
      '<number label="Unrelated" bind="count" min="0" max="10" initial="1">',
    ].join('\n');
    const compiled = compileLocal(source);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const runtime = createLocalRuntime(compiled.document);
    try {
      const range = findComponent(compiled.document.nodes, 'range-slider');
      expect(runtime.setMany(range, { start: 7, end: 9 })).toEqual([]);
      expect(runtime.setParameter('count', 5)).toEqual([]);
      const state = createLocalStateFile(compiled.document, runtime.snapshot().state);
      const macroState = captureLocalMacroState(runtime);
      runtime.reset(compiled.document.nodes[0]);
      expect([runtime.get(range, 'start'), runtime.get(range, 'end')]).toEqual([1, 3]);

      const prepared = prepareStandaloneDocument(source, state, undefined, undefined, undefined, false, macroState);
      const restored = createLocalRuntime(prepared.document);
      try {
        const restoredRange = findComponent(prepared.document.nodes, 'range-slider');
        expect(restoreLocalRuntimeValues(restored, prepared.restoredValues!)).toEqual([]);
        expect([restored.get(restoredRange, 'start'), restored.get(restoredRange, 'end')]).toEqual([7, 9]);
        restored.reset(prepared.document.nodes[0]);
        expect([restored.get(restoredRange, 'start'), restored.get(restoredRange, 'end')]).toEqual([1, 3]);
        restored.reset(prepared.document.nodes[1]);
        expect(restored.getParameter('count')).toBe(5);
      } finally {
        restored.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });

  it('carries exact macro state only in interactive HTML and preserves private reset defaults', () => {
    const source = [
      '<!-- reactive-md: local-draft-4 + macros -->',
      '<macro name="counter">',
      '<panel>',
      '<number bind="count" label="Count" initial="1">',
      '</panel>',
      '</macro>',
      '<use macro="counter">',
    ].join('\n');
    const compiled = compileLocal(source);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const runtime = createLocalRuntime(compiled.document);
    try {
      expect(runtime.set(findComponent(compiled.document.nodes, 'number'), 5)).toEqual([]);
      const state = createLocalStateFile(compiled.document, runtime.snapshot().state);
      const macroState = captureLocalMacroState(runtime);
      const options = {
        title: 'Counter', source, state, macroState, staticMarkup: '<p>Counter</p>', css: 'body{}',
      };
      const html = createShareableHtml({ ...options, mode: 'interactive', runtimeScript: 'void 0;' });
      const payload = parseMountPayload(JSON.parse(html.match(/application\/reactive-md\+json"[^>]*>([^<]+)/)![1]));
      expect(payload).toMatchObject({ ok: true, payload: { macroState, hydrate: true } });
      if (!payload.ok) throw new Error(JSON.stringify(payload.diagnostics));
      const prepared = prepareStandaloneDocument(
        source, state, undefined, payload.payload.compileOptions, undefined, false, payload.payload.macroState,
      );
      const restored = createLocalRuntime(prepared.document);
      try {
        const control = findComponent(prepared.document.nodes, 'number');
        expect(restored.get(control)).toBe(1);
        expect(restoreLocalRuntimeValues(restored, prepared.restoredValues!)).toEqual([]);
        expect(restored.get(control)).toBe(5);
        restored.reset(prepared.document.nodes[0]);
        expect(restored.get(control)).toBe(1);
      } finally {
        restored.dispose();
      }
      expect(createShareableHtml({ ...options, mode: 'static' })).not.toContain(macroState.sourceDigest);
      expect(() => createShareableHtml({
        ...options, macroState: { ...macroState, sourceDigest: 'sha256:' + '0'.repeat(64) },
        mode: 'interactive', runtimeScript: 'void 0;',
      })).toThrow(/different source/);
    } finally {
      runtime.dispose();
    }
  });

  it('produces static HTML without scripts and records generator/state metadata', () => {
    const { runtime, file } = fixture();
    try {
      const html = createShareableHtml({
        title: 'A <title> & "quotes"',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"><p>There are 7 people.</p></article>',
        css: '.md-document { color: black; }',
        mode: 'static',
        generator: { name: 'reactive-md', version: '0.4.0' },
        notices: 'MIT <third-party>',
      });
      expect(html).toContain('<!doctype html>');
      expect(html).toContain('There are 7 people.');
      expect(html).toContain('reactive-md-html/v1');
      expect(html).toContain('content="static"');
      expect(html).toContain('local-draft-4');
      expect(html).toContain('reactive-md 0.4.0');
      expect(html).toContain('<title>A &lt;title&gt; &amp; "quotes"</title>');
      expect(html).toContain('default-src &#39;none&#39;');
      expect(html).toContain('img-src data:');
      expect(html).not.toContain('connect-src');
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('application/reactive-md+json');
      expect(html).toContain('&lt;third-party&gt;');
    } finally {
      runtime.dispose();
    }
  });

  it('escapes JSON, runtime and notices so script elements cannot be terminated', () => {
    const { runtime } = fixture();
    try {
      const marker = '</script><script>alert("x")</script>\u2028';
      const html = createShareableHtml({
        title: 'Share',
        source: `${runtime.document.source}\n${marker}`,
        state: createLocalStateFile(
          { ...runtime.document, source: `${runtime.document.source}\n${marker}` },
          runtime.snapshot().state,
        ),
        staticMarkup: '<article class="md-document"></article>',
        css: 'body { color: black; }',
        mode: 'interactive',
        runtimeScript: `globalThis.x = "</script><script>alert(1)</script>";`,
        notices: '</template><script>alert(2)</script>',
      });
      const scriptClosings = (html.match(/<\/script>/g) ?? []).length;
      expect(scriptClosings).toBe(2);
      expect(html).toContain('\\u003c/script');
      expect(html).toContain('\\u2028');
      expect(html).not.toContain('</template><script>alert(2)</script>');
      expect(html).toContain('application/reactive-md+json');
    } finally {
      runtime.dispose();
    }
  });

  it('embeds only verified raster data URLs in the auto-mount payload', () => {
    const { runtime, file } = fixture();
    try {
      const html = createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: 'globalThis.mounted = true;',
        images: { 'images/chart.png': 'data:image/png;base64,AAAA' },
      });
      expect(html).toContain('"images":{"images/chart.png":"data:image/png;base64,AAAA"}');
      expect(html).toContain('reactive-md-image-count" content="1"');
      expect(() => createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: 'globalThis.mounted = true;',
        images: { 'images/chart.png': 'javascript:alert(1)' },
      })).toThrow(/base64 PNG/);
    } finally {
      runtime.dispose();
    }
  });

  it('embeds document identity and a validated component state sidecar', () => {
    const { runtime, file } = fixture();
    const key = 'doc:doc:state:demo';
    const componentState = {
      format: 'reactive-md-component-state-document/v1' as const,
      records: {
        [key]: {
          format: 'reactive-md-component-state/v1' as const,
          component: 'example/game',
          componentVersion: '1.0.0',
          stateVersion: 1,
          key,
          documentId: 'doc',
          data: { score: 4 },
        },
      },
    };
    try {
      const html = createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: 'globalThis.mounted = true;',
        documentId: 'doc',
        randomSeed: 7,
        componentState,
      });
      expect(html).toContain('"documentId":"doc"');
      expect(html).toContain('"randomSeed":7');
      expect(html).toContain('"componentState":{"format":"reactive-md-component-state-document/v1"');
      expect(() => createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: 'globalThis.mounted = true;',
        documentId: 'bad\u0000id',
      })).toThrow(/documentId/);
      expect(() => createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: 'globalThis.mounted = true;',
        randomSeed: -1,
      })).toThrow(/randomSeed/);
      expect(() => createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: 'globalThis.mounted = true;',
        componentState: { format: 'nope', records: {} } as never,
      })).toThrow(/invalid component state/);
    } finally {
      runtime.dispose();
    }
  });

  it('rejects state files from another source and missing interactive runtime code', () => {
    const { runtime, file } = fixture();
    try {
      expect(() => createShareableHtml({
        title: 'Share',
        source: `${runtime.document.source}\nchanged`,
        state: file,
        staticMarkup: '<article></article>',
        css: 'body{}',
        mode: 'static',
      })).toThrow(/does not belong/);
      expect(() => createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article></article>',
        css: 'body{}',
        mode: 'interactive',
      })).toThrow(/requires the standalone runtime/);
    } finally {
      runtime.dispose();
    }
  });

  it('rebases exported state into the reset baseline', () => {
    const { document, runtime, file } = fixture();
    try {
      const outcome = resolveLocalStateBaseline(document, file);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.baseline.document.bindings.people.initial).toBe(7);
      expect(outcome.baseline.document.initialState.people).toBe(7);
      const replay = createLocalRuntime(outcome.baseline.document);
      try {
        expect(replay.snapshot().state.people).toBe(7);
        const slider = findComponent(outcome.baseline.document.nodes, 'slider');
        replay.set(slider, 9);
        replay.reset(slider);
        expect(replay.snapshot().state.people).toBe(7);
      } finally {
        replay.dispose();
      }
      expect(JSON.parse(serializeLocalState(file))).toMatchObject({
        format: LOCAL_STATE_FORMAT,
        parameters: { people: 7 },
      });
    } finally {
      runtime.dispose();
    }
  });

  it('serializes inline JSON without HTML-sensitive characters', () => {
    const serialized = serializeForScript({ text: '</script><!--&\u2028\u2029' });
    expect(serialized).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(serialized)).toEqual({ text: '</script><!--&\u2028\u2029' });
  });

  it('escapes inline scripts without breaking strings, templates or unicode regexes', () => {
    const source = [
      'const closing = "</script><!--<script>";',
      'const template = `</script><!--<script>`;',
      'const htmlComment = /<!--/u.test("<!--");',
      'const scriptTag = /<script\\b/u.test("<script ");',
      'return [closing, template, htmlComment, scriptTag];',
    ].join('\n');
    const escaped = escapeInlineScript(source);
    expect(escaped).not.toMatch(/<\/script/i);
    expect(escaped).not.toContain('<!--');
    expect(escaped).not.toMatch(/<script/i);
    const run = new Function(escaped) as () => unknown[];
    expect(run()).toEqual(['</script><!--<script>', '</script><!--<script>', true, true]);
  });

  it('keeps the runtime script executable inside the envelope', () => {
    const { runtime, file } = fixture();
    try {
      const html = createShareableHtml({
        title: 'Share',
        source: runtime.document.source,
        state: file,
        staticMarkup: '<article class="md-document"></article>',
        css: 'body{}',
        mode: 'interactive',
        runtimeScript: [
          'const closing = "</script><!--<script>";',
          'globalThis.__reactiveMDInlineCheck = [closing, /<!--/u.test("<!--"), /<script\\b/u.test("<script ")];',
        ].join('\n'),
      });
      expect(html).not.toContain('<!--');
      const runtimeScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
      expect(runtimeScript).toBeDefined();
      expect(runtimeScript).not.toMatch(/<\/script/i);
      expect(runtimeScript).not.toContain('<!--');
      expect(runtimeScript).not.toMatch(/<script/i);
      new Function(runtimeScript!)();
      expect((globalThis as { __reactiveMDInlineCheck?: unknown }).__reactiveMDInlineCheck)
        .toEqual(['</script><!--<script>', true, true]);
    } finally {
      delete (globalThis as { __reactiveMDInlineCheck?: unknown }).__reactiveMDInlineCheck;
      runtime.dispose();
    }
  });
});

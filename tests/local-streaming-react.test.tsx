import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocalReactiveDocument } from '../src/react/rendering/document/LocalDocumentView';
import type { LocalSourcePhase } from '../src/local/types';

// A model stream commonly ends mid-component: the closing tag has not arrived
// yet. The streaming phase must keep that tail readable instead of failing the
// whole preview. Final compilation is unchanged.
const PARTIAL = [
  '<panel title="Plan">',
  '<slider bind="people" label="People" initial="2" min="1" max="10">',
  '',
  'Monthly cost: {{ people * 100 }}',
].join('\n');
const COMPLETE = `${PARTIAL}\n</panel>`;

describe('LocalReactiveDocument streaming source phase', () => {
  it('renders an unclosed component snapshot as readable fallback', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument source={PARTIAL} sourcePhase="streaming" />,
    );
    expect(html).toContain('data-local-fallback');
    expect(html).toContain('&lt;panel title=&quot;Plan&quot;&gt;');
    expect(html).toContain('Monthly cost:');
    // No fatal panel: the snapshot is provisional, not broken.
    expect(html).not.toContain('local-inactive');
    expect(html).not.toContain('syntax errors');
    // Streaming renders read-only so side effects stay deferred.
    expect(html).toContain('data-render-mode="static"');
    expect(html).not.toContain('role="slider"');
  });

  it('renders the completed document with normal control markup at final', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument source={COMPLETE} sourcePhase="final" />,
    );
    expect(html).not.toContain('local-inactive');
    expect(html).not.toContain('data-local-fallback');
    expect(html).toContain('md-panel local-panel');
    expect(html).toContain('role="slider"');
    expect(html).toContain('local-interpolation">200');
  });

  it('keeps a final snapshot readable when the host asks for static output', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument source={COMPLETE} sourcePhase="final" mode="static" />,
    );
    expect(html).toContain('local-static');
    expect(html).toContain('data-local-static-value="">2');
    expect(html).toContain('local-interpolation">200');
    expect(html).not.toContain('role="slider"');
  });

  it('renders repeated identical streaming snapshots and a final transition without errors', () => {
    const snapshot = <LocalReactiveDocument source={PARTIAL} sourcePhase="streaming" />;
    const first = renderToStaticMarkup(snapshot);
    const second = renderToStaticMarkup(snapshot);
    expect(first).toBe(second);
    expect(first).toContain('data-local-fallback');

    // A phase change is an ordinary re-render inside one session; the final
    // markup replaces the provisional fallback and never shows the fatal
    // panel. Effects (diagnostics callbacks) do not run under SSR, so this
    // covers the rendered contract only.
    const final = renderToStaticMarkup(
      <LocalReactiveDocument source={COMPLETE} sourcePhase="final" mode="static" />,
    );
    expect(final).not.toContain('data-local-fallback');
    expect(final).not.toContain('local-inactive');
    expect(final).toContain('local-interpolation">200');
  });

  it('keeps source visible when compile limits prevent a streaming preview', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument
        source={PARTIAL}
        sourcePhase="streaming"
        compileOptions={{ limits: { maxSyntaxNodes: 0 } }}
      />,
    );
    expect(html).toContain('data-local-fallback');
    expect(html).not.toContain('role="alert"');
  });

  it.each(['streaming', 'final'] as const)('shows recoverable source literally in %s', (sourcePhase) => {
    const compileOptions = { strict: false };
    const quiz = '<select bind="choice" label="Pick">\n<option';
    for (const [source, expected] of [
      ['<!-- reactive-md: local-draft-4', '&lt;!-- reactive-md: local-draft-4'],
      [quiz, '&lt;option'],
      ['# Keep this\n\n{{ missing }}', '{{ missing }}'],
      ['# Keep this\n\n{{ 1 / 0 }}', '{{ 1 / 0 }}'],
      ['<alert tone="{{ \'xyz\' }}">Body</alert>', '&lt;alert tone='],
      ['<data-table label="Table" rows="{{ [1,1] }}" key="{{ item }}">\n<column label="Col" value="{{ item }}">\n</data-table>', '&lt;data-table'],
      ['<select bind="chosen" label="Choose" initial="yes">\n<option value="yes">{{ 1 / 0 }}</option>\n</select>', '&lt;select'],
      ['<plot>\n$$ y = 1 / 0 $$\n</plot>', '$$ y = 1 / 0 $$'],
    ]) {
      const html = renderToStaticMarkup(<LocalReactiveDocument source={source} sourcePhase={sourcePhase} compileOptions={compileOptions} />);
      expect(html).toContain('data-local-fallback');
      expect(html).toContain(expected);
      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain('Cannot compute');
      if (source.startsWith('# Keep this')) expect(html).toMatch(/<h1[^>]*>/);
    }
  });

  it.each(['streaming', 'final'] as const)('shows the fatal panel for a complete invalid version in %s', (sourcePhase) => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument source="<!-- reactive-md: local-draft-99 -->" sourcePhase={sourcePhase} compileOptions={{ strict: false }} />,
    );
    expect(html).toContain('local-inactive');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('data-local-fallback');
  });

  it('keeps omitted-phase output identical to an explicit final phase', () => {
    const legacy = renderToStaticMarkup(<LocalReactiveDocument source={COMPLETE} />);
    const explicit = renderToStaticMarkup(
      <LocalReactiveDocument source={COMPLETE} sourcePhase="final" />,
    );
    expect(legacy).toBe(explicit);
  });

  it('honors compileOptions.sourcePhase when the prop is omitted', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument source={PARTIAL} compileOptions={{ sourcePhase: 'streaming' }} />,
    );
    expect(html).toContain('data-local-fallback');
    expect(html).toContain('data-render-mode="static"');
    expect(html).not.toContain('local-inactive');
  });

  it('lets the prop win over compileOptions.sourcePhase', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument
        source={COMPLETE}
        sourcePhase="final"
        compileOptions={{ sourcePhase: 'streaming' }}
      />,
    );
    expect(html).not.toContain('data-local-fallback');
    expect(html).toContain('role="slider"');
  });

  it('fails closed for an unsupported runtime sourcePhase prop', () => {
    const html = renderToStaticMarkup(
      <LocalReactiveDocument
        source={COMPLETE}
        sourcePhase={'streamingg' as unknown as LocalSourcePhase}
      />,
    );
    expect(html).toContain('local-inactive');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('role="slider"');
  });

  it('accepts a transient diagnostics callback without changing the rendered document', () => {
    const seen: unknown[] = [];
    const html = renderToStaticMarkup(
      <LocalReactiveDocument
        source={PARTIAL}
        sourcePhase="streaming"
        onTransientDiagnostics={(diagnostics) => seen.push(diagnostics)}
      />,
    );
    // Effects do not run during server rendering, so the callback stays
    // untouched; the prop must not affect provisional markup either.
    expect(seen).toEqual([]);
    expect(html).toContain('data-local-fallback');
    expect(html).not.toContain('local-inactive');
  });
});

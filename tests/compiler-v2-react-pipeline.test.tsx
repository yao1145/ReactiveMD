import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocalReactiveDocument } from '../src/react/rendering/document/LocalDocumentView';
import { LocalReactiveDocumentV2, LocalReactiveDocumentV2Lazy } from '../src/react';
import { compileV2 } from '../src/compiler/frontends/javascript/compiler';
import { createLocalConfig } from '../src/assemblies/default-config';
import { getLocalComponentDefinition } from '../src/assemblies/default-registry';
import { localComponentDigest } from '../src/sdk/manifest';
import { loadDefaultComponentView } from '../src/components/default-lazy-views';
import { DEFAULT_COMPONENT_VIEWS } from '../src/components/default-preset';
import { DEFAULT_COMPONENT_NAMES } from '../src/presets/default-semantics';

describe('experimental V2 source-to-render entry', () => {
  it('loads the same builtin implementations through the lazy view entry', async () => {
    const eager = new Set(['slider', 'number', 'panel']);
    const lazy = DEFAULT_COMPONENT_NAMES.filter(name => !eager.has(name));
    const views = await Promise.all(lazy.map(loadDefaultComponentView));
    expect(views).toEqual(lazy.map(name => DEFAULT_COMPONENT_VIEWS[name]));
    expect(loadDefaultComponentView('unknown-component')).toBeUndefined();
  });

  it('keeps default slider and number markup in interactive and static mode', () => {
    const source = [
      '<panel>',
      '<slider bind="amount" label="Amount" initial="2">',
      '<number bind="counterValue" label="Count" initial="6">',
      '</panel>',
    ].join('\n');
    for (const mode of ['interactive', 'static'] as const) {
      const props = { source, mode, locale: 'zh' as const, initialParameters: { amount: 9 } };
      const rendered = renderToStaticMarkup(<LocalReactiveDocumentV2 {...props} />);
      expect(rendered).toBe(renderToStaticMarkup(<LocalReactiveDocument {...props} />));
      expect(rendered).toContain('Amount');
      expect(rendered).toContain('Count');
    }
  });

  it('renders stock badges, text fields and tables without JavaScript', () => {
    const source = [
      '<badge tone="success">SSR-ready</badge>', '',
      '<input bind="name" label="Reader" initial="Alice">', '',
      '<table label="Items">', '| Item | Count |', '| --- | --- |', '| Paper | 2 |', '</table>',
    ].join('\n');
    for (const mode of ['interactive', 'static'] as const) {
      const markup = renderToStaticMarkup(<LocalReactiveDocumentV2 source={source} mode={mode} />);
      expect(markup).toBe(renderToStaticMarkup(<LocalReactiveDocument source={source} mode={mode} />));
      expect(markup).toContain('SSR-ready');
      expect(markup).toContain('Alice');
      expect(markup).toContain('Paper');
      expect(markup).not.toContain('data-rmd-component-load');
    }
    const lazyMarkup = renderToStaticMarkup(<LocalReactiveDocumentV2Lazy source={source} />);
    expect(lazyMarkup).toContain('data-rmd-component-load="loading"');
  });

  it('uses only the stock views present in the supplied configuration', () => {
    const slider = getLocalComponentDefinition('slider')!;
    const config = createLocalConfig({ presets: [], components: [slider] });
    const sliderMarkup = renderToStaticMarkup(<LocalReactiveDocumentV2 config={config}
      source={'<slider bind="n" label="Custom assembly" initial="2">'} />);
    expect(sliderMarkup).toContain('data-rmd-slider="arc"');
    expect(sliderMarkup).toContain('Custom assembly');
    const numberMarkup = renderToStaticMarkup(<LocalReactiveDocumentV2 config={config}
      source={'<number bind="n" label="Removed control" initial="2">'} />);
    expect(numberMarkup).not.toContain('data-rmd-component="number"');
  });

  it('publishes one reusable deeply frozen plain manifest per actual component', () => {
    const first = compileV2('<input bind="one" label="One">');
    const second = compileV2('<input bind="two" label="Two">');
    if (!first.supported || !first.result.ok || !second.supported || !second.result.ok) {
      throw new Error('Expected successful V2 input compilation');
    }
    const firstDefinitions = first.result.document.componentDefinitions!;
    const secondDefinitions = second.result.document.componentDefinitions!;
    expect(firstDefinitions).not.toBe(secondDefinitions);
    const manifest = firstDefinitions[0];
    expect(manifest).toBe(secondDefinitions[0]);
    expect(Object.getPrototypeOf(manifest.props)).toBe(Object.prototype);
    expect(Object.isFrozen(manifest.props.label)).toBe(true);
    expect(localComponentDigest(manifest)).toBe(localComponentDigest(getLocalComponentDefinition('input')!));
    const external = structuredClone(manifest);
    const changed = { ...external, props: { ...external.props, label: { ...external.props.label, static: true } } };
    expect(localComponentDigest(changed)).not.toBe(localComponentDigest(manifest));
  });

  it('renders reference links through the V2 source entry', () => {
    const source = 'Open [the site][1].\n\n[1]: https://example.com';
    expect(compileV2(source).result.ok).toBe(true);
    const rendered = renderToStaticMarkup(<LocalReactiveDocumentV2 source={source} />);
    expect(rendered).toBe(renderToStaticMarkup(<LocalReactiveDocument source={source} />));
    expect(rendered).toContain('the site');
  });
});

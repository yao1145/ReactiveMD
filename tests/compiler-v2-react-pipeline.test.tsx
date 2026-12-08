import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocalReactiveDocument } from '../src/react/rendering/document/LocalDocumentView';
import { LocalReactiveDocumentV2 } from '../src/react/rendering/document/LocalReactiveDocumentV2';
import { compileV2 } from '../src/local/compiler-v2/compiler';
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

  it('renders references through the compatibility parser when V2 declines the syntax', () => {
    const source = 'Open [the site][1].\n\n[1]: https://example.com';
    expect(compileV2(source).supported).toBe(false);
    const rendered = renderToStaticMarkup(<LocalReactiveDocumentV2 source={source} />);
    expect(rendered).toBe(renderToStaticMarkup(<LocalReactiveDocument source={source} />));
    expect(rendered).toContain('the site');
  });
});

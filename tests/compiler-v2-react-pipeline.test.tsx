import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocalReactiveDocument } from '../src/react/rendering/document/LocalDocumentView';
import { LocalReactiveDocumentV2 } from '../src/react/rendering/document/LocalReactiveDocumentV2';
import { compileV2 } from '../src/local/compiler-v2/compiler';

describe('experimental V2 source-to-render entry', () => {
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

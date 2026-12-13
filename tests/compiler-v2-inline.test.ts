import { describe, expect, it } from 'vitest';
import { parseInline } from '../src/compiler/core/syntax/inline-parser';
import { parseLocal } from '../src/local/parsing/parser';
import type { LocalNode } from '../src/local/types';

function unoffset(node: LocalNode): unknown {
  const { type, range, value, children, url, title } = node;
  return {
    type, from: range.start, to: range.end,
    ...(value === undefined ? {} : { value }),
    ...(children === undefined ? {} : { children: children.map(unoffset) }),
    ...(url === undefined ? {} : { url }),
    ...(title === undefined ? {} : { title }),
  };
}

describe('V2 inline parser', () => {
  it('materializes UTF-16 ranges relative to the supplied block source', () => {
    const source = 'skip 😀 **x** end';
    expect(parseInline(source, 5, 13, {})).toEqual([
      { type: 'text', from: 5, to: 8, value: '😀 ' },
      {
        type: 'strong', from: 8, to: 13, children: [
          { type: 'text', from: 10, to: 11, value: 'x' },
        ],
      },
    ]);
  });

  it.each([
    'a *one **two** and three*',
    'a ***both***, **left*** and x_y_z',
    'a ***b **c*',
    'a ~~gone~~ and ~also~',
    'a **{{ n }}** and _{{ "}}" }}_',
    'a {{x}}{{y}} b',
    'a **{{x}}**😀, b',
    'a a*{{x}}*b and a_{{x}}_b',
    'a `{{ $x$ ** <plot> }}` b',
    'a `` `text` `` b',
    'a unmatched `code and **attention',
    'A 😀 and [**bold**](https://example.test).',
    'And $x + y$ or \\(z^2\\).',
    'The price is $5 and $10.',
    'a www.example.com b',
    'a WWW.Example.com.',
    'a https://example.test/f?p=1#top b',
    'a http://example.test!',
    'a &amp; &quot; &apos; &lt; &gt; &nbsp; &copy; &#128512; &#x1F600; b',
    'a &amp; \r\nb',
    'a &#42;entity&#42; and &amp;copy;',
    'a \\*literal\\* and unmatched **open',
    'a \r\nb',
    'a **b** \r\nc',
    'a  \r\nb and c\\\r\nd',
  ])('agrees with the existing parser for %j', (source) => {
    for (const markdownBreaks of [false, true]) {
      const reference = parseLocal(source, { markdownBreaks });
      const actual = parseInline(source, 0, source.length, { markdownBreaks, gfm: true });
      expect(reference.diagnostics).toEqual([]);
      expect(reference.nodes).toHaveLength(1);
      expect(reference.nodes[0].type).toBe('paragraph');
      expect(actual).toEqual(reference.nodes[0].children?.map(unoffset));
    }
  });

  it('treats tilde runs as text when GFM is disabled', () => {
    const source = 'a ~text~';
    expect(parseInline(source, 0, source.length, { gfm: false })).toEqual([
      { type: 'text', from: 0, to: source.length, value: source },
    ]);
  });

  it.each([
    'a {{ unclosed',
    'a [reference]',
    'a &CounterClockwiseContourIntegral; entity',
    'a &#0; invalid numeric entity',
    'a <Button />',
    'a mail@example.test',
    'a (https://example.test).',
    'a www&#46;example.test',
    'a *!-*~~b**~~** b',
    'a $$display$$ b',
  ])('defers unsupported syntax in %j', (source) => {
    expect(parseInline(source, 0, source.length, { gfm: true })).toBeUndefined();
  });
});

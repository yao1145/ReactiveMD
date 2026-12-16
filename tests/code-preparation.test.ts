import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src';
import { prepareLocalCodeHighlights, acceptLocalCodeHighlights } from '../src/react/rendering/code/code-preparation';
import { highlightCode, readTokens } from '../src/react/rendering/code/highlight';

const sample = 'print("<tag>")\n# comments & spaces';

describe('optional code preparation', () => {
  it('only suggests bounded explicit code blocks and transfers no source or markup', () => {
    const result = compileLocal(['# Heading', '~~~py\n' + sample + '\n~~~', '~~~\nhello\n~~~',
      '~~~ts\n' + 'x'.repeat(20001) + '\n~~~'].join('\n\n').replace(/\n/g, '\r\n'));
    if (!result.ok) throw new Error('fixture compilation failed');
    const { nodes } = result.document;
    const [payload] = prepareLocalCodeHighlights(nodes);
    const hints = structuredClone(payload, { transfer: [payload.tape.buffer] });
    expect(payload.tape.byteLength).toBe(0);
    expect(hints.tape[0]).toBe(1);
    expect(hints.tape[1]).toBe(hints.tape.length - 2);
    expect(hints.scopes.join('')).not.toMatch(/comments|<|>/);
    acceptLocalCodeHighlights(nodes, hints);
    expect(highlightCode(nodes[1].value!, 'py').markup?.__html).toContain('&lt;tag&gt;');
    const chunks = [...prepareLocalCodeHighlights(Array(300).fill(nodes[1]))];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.reduce((size, packet) => size + packet.tape.length, 0)).toBe(hints.tape.length * 256);
    let index = 0;
    for (const packet of chunks) {
      expect(packet.tape.length).toBeLessThanOrEqual(hints.tape.length * 32);
      for (let i = 0; i < packet.tape.length; i += 2 + packet.tape[i + 1]) {
        expect(packet.tape[i]).toBe(index++);
      }
    }
    expect(index).toBe(256);
  });

  it.each([['python', sample], ['ts', 'const y = "<svg>"'], ['html', '<div class="item">hello</div>']])(
    'reconstructs the exact escaped spans for %s', (language, value) => {
      const result = compileLocal('~~~' + language + '\n' + value + '\n~~~');
      if (!result.ok) throw new Error('fixture compilation failed');
      const [{ tape, scopes }] = prepareLocalCodeHighlights(result.document.nodes);
      expect(tape.length).toBeGreaterThan(2);
      expect(readTokens(value, tape.subarray(2), scopes)).toBe(highlightCode(value, language).markup?.__html);
    },
  );

  it('does not accept injected HTML or mismatched or unbalanced intervals', () => {
    for (const bad of [[-1, 2, 0], [-2, 2], [2, 0], [99], [1], [2, 1], [-3, 1, 0]]) {
      expect(readTokens('<>', Int32Array.from(bad), ['"><script>', 'hljs-comment'])).toBeUndefined();
    }
  });
});
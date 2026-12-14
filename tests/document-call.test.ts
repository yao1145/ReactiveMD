import { describe, expect, it } from 'vitest';
import { scanDocumentCall } from '../src/local/evaluation/expression/document-call';
import fixture from './fixtures/p4-document-expressions.json';

describe('authored document call ranges', () => {
  it('keeps argument parentheses, nesting and original UTF-16 positions', () => {
    for (const { expression, args } of fixture.calls) {
      if (!args) continue;
      const prefix = '报价 🧾 ';
      const call = scanDocumentCall(prefix + expression, prefix.length)!;
      expect(call.args.map(({ start, end }) => [start - prefix.length, end - prefix.length])).toEqual(args);
      expect(call.close).toBe(prefix.length + expression.length - 1);
    }
  });

  it('retains empty and unfinished slots but ignores commas in strings and nested calls', () => {
    const source = 'quote (1, , "a,b", [1,2], min(2, 3), ';
    const call = scanDocumentCall(source)!;
    expect(call.close).toBeUndefined();
    expect(call.args.map(({ start, end }) => source.slice(start, end))).toEqual(['1', '', '"a,b"', '[1,2]', 'min(2, 3)', '']);
    expect(call.commas).toHaveLength(5);
    expect(scanDocumentCall('quote()')?.args).toEqual([]);
    expect(scanDocumentCall('literal')).toBeUndefined();
  });
});

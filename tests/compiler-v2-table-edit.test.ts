import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { compileV2, createCompilerV2Session } from '../src/local/compiler-v2/compiler';
import type { LocalCompileResult, LocalDocument, LocalNode } from '../src/local/types';

type Outcome = ReturnType<typeof compileV2>;

function unwrap(outcome: Outcome): Extract<LocalCompileResult, { ok: true }> {
  if (!outcome.supported) throw new Error(`${outcome.reason} at ${outcome.offset}`);
  if (!outcome.result.ok) throw new Error(JSON.stringify(outcome.result.diagnostics));
  return outcome.result;
}

function fixture(count: number, wrapped: boolean): string {
  const rows = Array.from({ length: count }, (_, index) => {
    const label = String(index).padStart(4, '0');
    return `| Row ${label} porridge | {{ base + ${index} }} |`;
  });
  const table = ['| Item | Value |', '| :--- | ---: |', ...rows].join('\n');
  return [
    '<number bind="base" label="Base" initial="1">',
    wrapped ? `<card>\n\n${table}\n\n</card>` : table,
    'After table.',
  ].join('\n\n');
}

function tableIn(document: LocalDocument, wrapped: boolean): LocalNode {
  const table = wrapped
    ? document.nodes.find(node => node.name === 'card')?.children?.find(node => node.type === 'table')
    : document.nodes.find(node => node.type === 'table');
  if (!table) throw new Error('Expected a GFM table');
  return table;
}

function findEdit(source: string, before: string, offset: number, count: number) {
  const at = source.indexOf(before);
  expect(at).toBeGreaterThanOrEqual(0);
  expect(source.lastIndexOf(before)).toBe(at);
  return { from: at + offset, to: at + offset + count };
}

function assertParity(outcome: Outcome, source: string, cold = compileV2(source)): LocalDocument {
  const result = unwrap(outcome);
  expect(result).toStrictEqual(unwrap(cold));
  expect(result).toStrictEqual(compileLocal(source));
  return result.document;
}

describe.each([{ placement: 'top-level', wrapped: false }, { placement: 'component', wrapped: true }])(
  '$placement table row checkpoints',
  ({ wrapped }) => {
    it('reparses one row and shifts later public ranges across repeated text and expression edits', () => {
      const original = fixture(1_000, wrapped);
      const session = createCompilerV2Session(original);
      const initial = assertParity(session.compile(), original);
      expect(tableIn(initial, wrapped).children).toHaveLength(1_001);
      let source = original;
      let previous = initial;
      const edits = [
        { before: 'Row 0500 porridge', at: 'Row 0500 '.length, remove: 'porridge'.length, insert: 'oatcakes' },
        { before: '{{ base + 500 }}', at: '{{ base '.length, remove: '+'.length, insert: '-' },
        { before: '{{ base - 500 }}', at: '{{ base - '.length, remove: '500'.length, insert: '12345' },
        { before: 'Row 0500 oatcakes', at: 'Row 0500 '.length, remove: 'oatcakes'.length, insert: 'pear' },
      ];
      for (const { before, at, remove, insert } of edits) {
        const { from, to } = findEdit(source, before, at, remove);
        const oldRows = tableIn(previous, wrapped).children!;
        const oldTail = previous.nodes.at(-1)!.range;
        const previousSource = source;
        const delta = insert.length - (to - from);
        source = source.slice(0, from) + insert + source.slice(to);
        const outcome = session.edit(from, to, insert);
        const next = assertParity(outcome, source);
        if (!outcome.supported) throw new Error('Expected incremental table support');
        expect(outcome.work.scannedCodeUnits).toBeLessThan(150);
        expect(outcome.work.reusedTableRows ?? 0).toBeGreaterThanOrEqual(999);

        const rows = tableIn(next, wrapped).children!;
        expect(rows).not.toBe(oldRows);
        expect(rows).toHaveLength(oldRows.length);
        expect(rows[500].range).toStrictEqual(oldRows[500].range);
        expect(rows[501].range).toStrictEqual({
          start: oldRows[501].range.start,
          end: oldRows[501].range.end + delta,
        });
        for (const index of [502, 1_000]) {
          const retired = oldRows[index].range;
          const shifted = rows[index].range;
          expect(shifted).toStrictEqual({ start: retired.start + delta, end: retired.end + delta });
          expect(source.slice(shifted.start, shifted.end)).toBe(previousSource.slice(retired.start, retired.end));
        }
        expect(next.nodes.at(-1)!.range).toStrictEqual({ start: oldTail.start + delta, end: oldTail.end + delta });
        expect(previous.source).toBe(previousSource);
        previous = next;
      }
      expect(initial.source).toBe(original);
    });

    it.each([
      { name: 'add a cell to a rectangular row', before: '{{ base + 5 }} |', at: '{{ base + 5 }} |'.length, remove: 0, insert: ' Extra |' },
      { name: 'replace a separator between physical rows', before: '{{ base + 5 }} |\n| Row 0006', at: '{{ base + 5 }} |'.length, remove: 2, insert: '\n| Added row | {{ base + 90 }} |\n|' },
    ])('returns to the block parser to $name', ({ before, at, remove, insert }) => {
      const source = fixture(12, wrapped);
      const session = createCompilerV2Session(source);
      assertParity(session.compile(), source);
      const { from, to } = findEdit(source, before, at, remove);
      const next = source.slice(0, from) + insert + source.slice(to);
      const hot = session.edit(from, to, insert);
      const cold = compileV2(next);
      if (!cold.supported) {
        expect(hot).toStrictEqual(cold);
        return;
      }
      assertParity(hot, next, cold);
      if (!hot.supported) throw new Error('Expected matching cold and hot coverage');
      expect(hot.work.reusedTableRows ?? 0).toBe(0);
    });
  },
);

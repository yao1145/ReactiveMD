import { afterAll, describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { compileV2, createCompilerV2Session } from '../src/local/compiler-v2/compiler';
import type { LocalCompileOptions } from '../src/local/types';
import corpus from './fixtures/compiler-v2-corpus.json';

type Outcome = ReturnType<typeof compileV2>;

const coverage = new Map<string, number>();

function check(
  label: string,
  source: string,
  expected: ReturnType<typeof compileLocal>,
  actual: Outcome,
  required = false,
): void {
  if (actual.supported) {
    expect(actual.result, label).toStrictEqual(expected);
    return;
  }

  expect(actual.offset, label).toBeGreaterThanOrEqual(0);
  expect(actual.offset, label).toBeLessThanOrEqual(source.length);
  expect(Number.isInteger(actual.offset), label).toBe(true);
  expect(actual.reason.trim(), label).not.toBe('');
  if (required) throw new Error(`${label} requires direct V2 support: ${actual.reason} at ${actual.offset}`);
  const gap = `${label}: ${actual.reason} at UTF-16 offset ${actual.offset}`;
  coverage.set(gap, (coverage.get(gap) ?? 0) + 1);
}

describe(`experimental compiler against V1 ${corpus.baseline.slice(0, 8)}`, () => {
  afterAll(() => {
    if (coverage.size) {
      const gaps = [...coverage].map(([gap, count]) => `${gap}${count > 1 ? ` (${count} occurrences)` : ''}`);
      console.info(`V2 coverage gaps (unsupported cases)\n${gaps.join('\n')}`);
    }
  });

  it.each(corpus.cases)('$name', ({ name, source, options, ok, diagnostic, recovery, required }) => {
    const expected = compileLocal(source, options);
    expect(expected.ok).toBe(ok);
    if (diagnostic) expect(expected.diagnostics.map(item => item.code)).toContain(diagnostic);
    if (recovery) expect(expected.recoveries?.map(item => item.code)).toContain(recovery);
    check(name, source, expected, compileV2(source, options), required);
    check(`${name} (session)`, source, expected, createCompilerV2Session(source, options).compile(), required);
  });

  it('keeps diagnostic and recovery ranges in raw UTF-16 coordinates', () => {
    const source = '🚀 前文\r\n\r\n<card>\n文字\r\n\r\n## 后续\n\n后文';
    const options: LocalCompileOptions = { strict: false };
    const expected = compileLocal(source, options);
    const start = source.indexOf('<card>');
    const end = source.indexOf('## 后续');
    expect(expected.ok).toBe(true);
    expect(expected.recoveries).toMatchObject([{
      code: 'local.recovery.unclosed',
      causeRange: { start, end: start + '<card>'.length },
      affectedRange: { start, end },
      boundary: 'heading',
    }]);
    expect(expected.diagnostics).toContainEqual(expect.objectContaining({
      code: 'local.recovery.unclosed',
      range: { start, end: start + '<card>'.length },
      line: 3,
      column: 1,
    }));
    check('raw UTF-16 recovery ranges', source, expected, compileV2(source, options));
  });

  it.each([
    '<badge tone="success">Ready</badge>',
    '# Build\n\n<badge>**Ready**</badge>  \n\n<badge></badge>\n\n# Next',
    '<panel>\n<badge tone="success">Ready</badge>\n\n</panel>',
  ])('keeps the paragraph wrapper and reserved IDs for a standalone inline component %s', source => {
    check('standalone inline component', source, compileLocal(source), compileV2(source), true);
  });

  it.each([
    'First line\n<badge>Ready</badge>',
    '<badge>Ready</badge>\nContinuation',
  ])('declines a standalone inline component mixed into a multiline paragraph %s', source => {
    expect(compileV2(source).supported).toBe(false);
  });

  it.each(corpus.traces)('$name', ({ name, source, options, edits, required }) => {
    let revision = source;
    const session = createCompilerV2Session(revision, options);
    const verify = (step: string, incremental: Outcome) => {
      const expected = compileLocal(revision, options);
      const cold = compileV2(revision, options);
      check(`${name} ${step} (cold)`, revision, expected, cold, required);
      check(`${name} ${step} (session)`, revision, expected, incremental, required);
      expect(incremental.supported, `${name} ${step} warm/cold coverage`).toBe(cold.supported);
      if (cold.supported && incremental.supported) {
        expect(incremental.result).toStrictEqual(cold.result);
      }
    };

    verify('initial', session.compile());
    for (const [index, { before, insert }] of edits.entries()) {
      const from = revision.indexOf(before);
      expect(from, `edit ${index + 1} of ${name}: ${before}`).toBeGreaterThanOrEqual(0);
      expect(revision.lastIndexOf(before), `unique edit ${index + 1} of ${name}`).toBe(from);
      const to = from + before.length;
      revision = revision.slice(0, from) + insert + revision.slice(to);
      verify(`edit ${index + 1}`, session.edit(from, to, insert));
    }
  });
});

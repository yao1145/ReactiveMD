import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { compileV2, createCompilerV2Session, type CompilerV2Result } from '../src/local/compiler-v2/compiler';

function supported(outcome: CompilerV2Result): Extract<CompilerV2Result, { supported: true }> {
  if (!outcome.supported) throw new Error(`${outcome.reason} at UTF-16 offset ${outcome.offset}`);
  return outcome;
}

function checkRevision(source: string, warm: CompilerV2Result, label: string): void {
  const cold = compileV2(source);
  expect(warm.supported, label).toBe(cold.supported);
  if (warm.supported && cold.supported) {
    expect(warm.result, label).toStrictEqual(cold.result);
    expect(cold.result, label).toStrictEqual(compileLocal(source));
  } else if (!warm.supported && !cold.supported) {
    expect(warm, label).toStrictEqual(cold);
  }
}

function prose(count: number, separator = '\n\n'): string {
  return Array.from({ length: count }, (_, index) => `Paragraph ${index} contains ordinary text.`).join(separator);
}

describe('incremental compiler v2', () => {
  it('reparses a bounded window and reuses both sides of a middle edit', () => {
    const source = prose(1000);
    const session = createCompilerV2Session(source);
    const initial = supported(session.compile());
    expect(initial.work.reparsedFrom).toBe(0);
    expect(initial.work.reparsedTo).toBe(source.length);
    expect(initial.work.scannedCodeUnits).toBe(source.length);
    expect(initial.work.reusedSpans).toBe(0);
    expect(initial.work.parsedSpans).toBeGreaterThan(1000);

    const from = source.indexOf('500 contains');
    const insert = '500 has';
    const to = from + '500 contains'.length;
    const revision = source.slice(0, from) + insert + source.slice(to);
    const warm = supported(session.edit(from, to, insert));
    checkRevision(revision, warm, 'middle edit');
    expect(warm.work.reparsedFrom).toBeGreaterThan(from - 150);
    expect(warm.work.reparsedFrom).toBeLessThanOrEqual(from);
    expect(warm.work.reparsedTo).toBeGreaterThanOrEqual(from + insert.length);
    expect(warm.work.reparsedTo).toBeLessThan(to + 150);
    expect(warm.work.scannedCodeUnits).toBeLessThan(250);
    expect(warm.work.parsedSpans).toBeGreaterThan(0);
    expect(warm.work.parsedSpans).toBeLessThan(10);
    expect(warm.work.reusedSpans).toBeGreaterThan(initial.work.parsedSpans - 10);

    const repeated = supported(session.compile());
    expect(repeated.result).toStrictEqual(warm.result);
    expect(repeated.work).toEqual({
      reparsedFrom: 0,
      reparsedTo: 0,
      scannedCodeUnits: 0,
      parsedSpans: 0,
      reusedSpans: initial.work.parsedSpans,
      semantics: 'static',
    });
  });

  it('matches cold and V1 ranges after UTF-16 and CRLF edits with reused spans', () => {
    let source = 'Before\r\n\r\nWhite 🧪 text\r\n\r\n## After\r\n\r\n**More** text\r\n\r\n<card>\r\nChild\r\n</card>\r\n';
    const session = createCompilerV2Session(source);
    checkRevision(source, supported(session.compile()), 'initial CRLF source');

    const initialAstral = source.indexOf('🧪');
    const carriageReturn = source.indexOf('\r\n\r\n## After');
    const edits: [string, number, number, string][] = [
      ['replacing one code unit of an astral character', initialAstral + 1, initialAstral + 2, '\uddec'],
      ['removing a carriage return from CRLF', carriageReturn, carriageReturn + 1, ''],
      ['restoring CRLF and shifting reused suffix spans', carriageReturn, carriageReturn, '\r'],
      ['inserting an astral character', initialAstral, initialAstral, '🪻'],
    ];
    for (const [label, from, to, insert] of edits) {
      source = source.slice(0, from) + insert + source.slice(to);
      const warm = supported(session.edit(from, to, insert));
      expect(warm.work.reusedSpans, label).toBeGreaterThan(0);
      checkRevision(source, warm, label);
    }
  });

  it.each([
    ['fence', '~~~ts\ntext\n', '~~~', 'Unclosed code fence'],
    ['component', '<card>\nText\n', '</card>', 'Unclosed container'],
  ])('recovers after a %s delimiter is removed and restored', (_, open, close, reason) => {
    const before = `Lead\n\n${open}`;
    const after = '\n\n## Suffix\n\nSuffix text.';
    const source = before + close + after;
    const session = createCompilerV2Session(source);
    checkRevision(source, supported(session.compile()), 'closed');

    const unclosed = session.edit(before.length, before.length + close.length, '');
    expect(unclosed).toMatchObject({ supported: false, reason });
    checkRevision(before + after, unclosed, 'unclosed');
    expect(session.compile()).toStrictEqual(unclosed);

    checkRevision(source, supported(session.edit(before.length, before.length, close)), 'restored');
  });

  it('keeps the current revision after rejecting invalid ranges', () => {
    const session = createCompilerV2Session('Initial text.\n\n## End');
    supported(session.compile());
    const updated = supported(session.edit(0, 'Initial'.length, 'Edited 🧪'));

    for (const [from, to] of [[-1, 0], [2, 1], [0, Infinity], [0, 99], [0.5, 2], [NaN, 1]]) {
      expect(() => session.edit(from!, to!, 'Invalid')).toThrow(RangeError);
      const current = supported(session.compile());
      expect(current.result).toStrictEqual(updated.result);
      expect(current.work.parsedSpans).toBe(0);
    }
    checkRevision('Edited 🧪 text.\n\n## End', supported(session.compile()), 'after invalid edits');
  });

  it('reuses evaluated metadata for isolated prose in a reactive document', () => {
    const source = '<slider bind="n" label="Amount" initial="2">\n\n## Original heading\n\nTotal: {{ n * 2 }}.\n\nMore prose.';
    const session = createCompilerV2Session(source);
    const initial = supported(session.compile());
    expect(initial.work.semantics).toBe('evaluated');
    if (!initial.result.ok) throw new Error('Expected a reactive document');
    initial.result.document.initialState.n = 99;
    const from = source.indexOf('Original');
    const replacement = 'Revised and longer';
    const result = supported(session.edit(from, from + 'Original'.length, replacement));
    expect(result.work.semantics).toBe('reused');
    if (!result.result.ok) throw new Error('Expected a reactive document after the edit');
    expect(result.result.document.dependencies).toBe(initial.result.document.dependencies);
    expect(Object.isFrozen(result.result.document.dependencies)).toBe(true);
    checkRevision(source.replace('Original', replacement), result, 'reactive document prose edit');
  });

  it('reuses unchanged semantics for prose beside an interpolation, but reevaluates an expression edit', () => {
    let source = '<slider bind="n" label="Amount" initial="2">\n\n## Original {{ n }}\n\nOriginal **formatted** text with {{ n * 2 }}.\n\nTail.';
    const session = createCompilerV2Session(source);
    const initial = supported(session.compile());
    for (const [before, insert, semantics] of [
      ['## Original', '## Revised heading', 'reused'],
      ['Original **', 'Updated **', 'reused'],
      ['n * 2', 'n * 3', 'evaluated'],
    ]) {
      const from = source.indexOf(before);
      expect(from).toBeGreaterThanOrEqual(0);
      const result = supported(session.edit(from, from + before.length, insert));
      source = source.slice(0, from) + insert + source.slice(from + before.length);
      expect(result.work.semantics).toBe(semantics);
      checkRevision(source, result, before);
      if (result.result.ok && initial.result.ok && semantics === 'reused') {
        expect(result.result.document.dependencies).toBe(initial.result.document.dependencies);
      }
    }
  });

  it('rechecks author metadata when a local edit adds or removes an author attribute', () => {
    const source = '<slider bind="n" label="Amount" initial="2">\n\nValue: {{ n }}';
    const session = createCompilerV2Session(source);
    checkRevision(source, supported(session.compile()), 'initial plain control');
    const from = source.indexOf('>');
    const css = ' css="color: red"';
    const edited = source.slice(0, from) + css + source.slice(from);
    const styled = supported(session.edit(from, from, css));
    checkRevision(edited, styled, 'styled control');
    if (!styled.result.ok) throw new Error('Expected a styled control');
    expect(styled.result.document.capabilities?.componentStyles).toEqual({ 'local-0': 'color: red' });
    checkRevision(source, supported(session.edit(from, from + css.length, '')), 'removed control style');
  });

  it('reevaluates heading edits when navigation observes heading slugs', () => {
    const source = '## Original heading\n\n<anchor id="unknown-heading">';
    const session = createCompilerV2Session(source);
    checkRevision(source, supported(session.compile()), 'initial jump target');
    const from = source.indexOf('Original');
    const result = supported(session.edit(from, from + 'Original'.length, 'Unknown'));
    expect(result.work.semantics).toBe('evaluated');
    checkRevision(source.replace('Original', 'Unknown'), result, 'edited jump target');
  });

  it('matches cold support and output through deterministic structural edits', () => {
    const variants = [
      'ordinary prose', '## Heading', '> Quoted 🧪 text', '**Strong** and plain text', '~~~txt\nbody\n~~~',
      '<card>\nContents\n</card>', '~~~txt\nunclosed', '<card>\nunclosed', '<div>unsupported HTML</div>', '',
    ];
    let state = 88301;
    function random(limit: number): number {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 0x100000000) * limit);
    }
    const blocks = ['Opening', 'A paragraph', 'Another paragraph', '## End'];
    const separator = '\n\n';
    const session = createCompilerV2Session(blocks.join(separator));
    supported(session.compile());
    const coverage = new Set<boolean>();

    for (let step = 0; step < 150; step++) {
      const index = random(blocks.length);
      const insert = variants[random(variants.length)]!;
      const from = blocks.slice(0, index).reduce((sum, block) => sum + block.length + separator.length, 0);
      const to = from + blocks[index]!.length;
      blocks[index] = insert;
      const warm = session.edit(from, to, insert);
      coverage.add(warm.supported);
      checkRevision(blocks.join(separator), warm, `edit ${step + 1} in block ${index}: ${JSON.stringify(insert)}`);
    }
    expect(coverage).toEqual(new Set([true, false]));
  });
});

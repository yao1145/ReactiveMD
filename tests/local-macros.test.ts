import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { compileLocalStreamingTracked } from '../src/compiler/core/session/streaming';
import { evaluateComputations } from '../src/local/evaluation/computations';
import { compileExpression, createTransformStage } from '../src/local/evaluation/expression/compile';
import { buildDataTableModel, evaluateDataTableRows } from '../src/react/rendering/table/data-table';
import {
  analyzeLocalSource, applyLocalState, captureLocalMacroState, compileLocal, completeLocalSource,
  createLocalCompileSession, createLocalRuntime,
  exportLocalState, inspectLocalSourceVersion, migrateLocalSource,
} from '../src/local';

const header = '<!-- reactive-md: local-draft-4 + macros -->';

function compile(...lines: string[]) {
  const result = compileLocal([header, ...lines].join('\n'));
  expect(result.diagnostics).toEqual([]);
  if (!result.ok) throw new Error('Expected a valid macro document');
  return result.document;
}

describe('interaction macros', () => {
  it('reads and preserves the opt-in declaration', () => {
    const source = `\uFEFF<!-- note -->\r\n${header}\r\n\r\nBody`;
    expect(inspectLocalSourceVersion(source)).toMatchObject({
      supported: true, declaredVersion: 'local-draft-4', features: ['macros'],
    });
    expect(migrateLocalSource(source)).toMatchObject({ ok: true, changed: false, source });
  });

  it('preserves registered tag names without opt-in and reports a conflict with opt-in', () => {
    const options = { hostComponents: [{ name: 'use', form: 'leaf' as const, props: {} }] };
    expect(compileLocal('<use>', options)).toMatchObject({
      ok: true, document: { nodes: [expect.objectContaining({ type: 'hostComponent', name: 'use' })] },
    });
    expect(compileLocal(`${header}\n<use macro="card">`, options)).toMatchObject({
      ok: false, diagnostics: [expect.objectContaining({ code: 'local.macro.conflict', range: { start: 0, end: header.length } })],
    });
  });

  it('expands forward references and leaves definitions hidden', () => {
    const document = compile('<use macro="greeting">', '<macro name="greeting">', '**Hi**', '</macro>');
    expect(document.nodes).toEqual([
      expect.objectContaining({ type: 'paragraph', children: [expect.objectContaining({ type: 'strong' })] }),
    ]);
  });

  it('isolates private state and connects an explicitly exposed output', () => {
    const document = compile(
      '<number bind="capacity" initial="8" min="1" label="Capacity">',
      '<macro name="seat-card" params="limit" outputs="seats">',
      '<computed name="left" value="{{ limit - seats }}">',
      '<panel>',
      '<slider bind="seats" label="Seats" min="1" max="{{ limit }}" initial="1">',
      '{{ left }}',
      '</panel>',
      '</macro>',
      '<use macro="seat-card" limit="{{ capacity }}" bind-seats="roomA">',
      '<use macro="seat-card" limit="{{ capacity }}">',
      '{{ roomA }}',
    );
    const runtime = createLocalRuntime(document);
    try {
      const panels = document.nodes.filter(node => node.name === 'panel');
      const [first, second] = panels.map(panel => panel.children!.find(node => node.name === 'slider')!);
      expect(runtime.parameterNames()).toEqual(['capacity', 'roomA']);
      expect(runtime.set(second, 4)).toEqual([]);
      expect(runtime.setParameter('roomA', 3)).toEqual([]);
      expect(runtime.get(first)).toBe(3);
      expect(runtime.get(second)).toBe(4);
      expect(Object.values(runtime.snapshot().state)).toContain(4);
      runtime.reset(panels[1]);
      expect(runtime.get(second)).toBe(1);
      expect(runtime.get(first)).toBe(3);
    } finally { runtime.dispose(); }
  });

  it('rejects recursion instead of partially expanding', () => {
    const result = compileLocal([header, '<macro name="loop">', '<use macro="loop">', '</macro>', '<use macro="loop">'].join('\n'));
    expect(result).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: 'local.macro.recursion' })] });
  });

  it('reports the authored argument and its definition for a dynamic static value', () => {
    const definition = '<macro name="counter" params="start">\n<number bind="n" initial="{{ start }}" label="N">\n</macro>';
    const call = '<use macro="counter" start="{{ initial }}">';
    const source = [header, '<number bind="initial" label="Initial">', definition, call].join('\n');
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find(item => item.code === 'local.macro.static')!;
    expect(source.slice(diagnostic.range.start, diagnostic.range.end)).toBe('start="{{ initial }}"');
    expect(diagnostic.relatedRanges?.map(item => [item.role, source.slice(item.range.start, item.range.end)])).toEqual([
      ['definition', definition], ['use', call],
    ]);
  });

  it('passes parent arguments and maps a nested output through the parent', () => {
    const document = compile(
      '<use macro="group" start="{{ 2 }}" bind-outer="total">',
      '<macro name="group" params="start" outputs="outer">',
      '<panel>',
      '<use macro="count" seed="{{ start }}" bind-value="outer">',
      '{{ outer }}',
      '</panel>',
      '</macro>',
      '<macro name="count" params="seed" outputs="value">',
      '<number bind="value" label="Value" initial="{{ seed }}">',
      '</macro>',
    );
    const runtime = createLocalRuntime(document);
    try {
      const control = document.nodes[0].children![0];
      expect(runtime.get(control)).toBe(2);
      expect(runtime.set(control, 7)).toEqual([]);
      expect(runtime.getParameter('total')).toBe(7);
      runtime.reset(document.nodes[0]);
      expect(runtime.getParameter('total')).toBe(2);
    } finally {
      runtime.dispose();
    }
  });

  it('locates an incompatible shared binding at the authored output mapping', () => {
    const source = [
      header, '<number bind="shared" label="Shared value">',
      '<macro name="switch" outputs="value">', '<toggle bind="value" label="Switch">', '</macro>',
      '<use macro="switch" bind-value="shared">',
    ].join('\n');
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find(item => item.code === 'local.macro.output')!;
    expect(source.slice(diagnostic.range.start, diagnostic.range.end)).toBe('bind-value="shared"');
    expect(diagnostic.relatedRanges?.map(item => item.role)).toEqual(['definition', 'use']);
  });

  it('locates an incompatible output at its own call when a later macro also maps the binding', () => {
    const source = [
      header,
      '<number bind="shared" label="Shared value">',
      '<macro name="switch" outputs="value">', '<toggle bind="value" label="Switch">', '</macro>',
      '<macro name="counter" outputs="value">', '<number bind="value" label="Count">', '</macro>',
      '<use macro="switch" bind-value="shared">',
      '<use macro="counter" bind-value="shared">',
    ].join('\n');
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find(item => item.code === 'local.macro.output')!;
    expect(diagnostic.range.start).toBe(source.indexOf('bind-value="shared"'));
    expect(diagnostic.relatedRanges?.some(item => item.role === 'use'
      && source.slice(item.range.start, item.range.end).startsWith('<use macro="switch"'))).toBe(true);
  });

  it('evaluates arguments on demand and memoizes values and errors within an environment', () => {
    const document = compile(
      '<number bind="amount" label="Amount" initial="2">',
      '<use macro="readout" wanted="{{ 10 / amount }}">',
      '<macro name="readout" params="wanted">',
      '{{ wanted + wanted }}',
      '</macro>',
    );
    const computations = document.computations!;
    const [name] = Object.keys(computations);
    const expression = compileExpression(computations[name].source);
    const evaluate = vi.fn(expression.evaluate);
    const expressions = new Map([[name, { ...expression, evaluate }]]);
    const snapshot = (amount: number) => evaluateComputations(computations, [name], expressions, { amount }, {}).environment;
    const success = snapshot(2);
    expect(evaluate).not.toHaveBeenCalled();
    expect(compileExpression(name + ' + ' + name).evaluate(success)).toBe(10);
    expect(evaluate).toHaveBeenCalledTimes(1);
    const failure = snapshot(0);
    expect(evaluate).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 2; i += 1) expect(() => failure[name]).toThrow(/zero/i);
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('keeps plotting references inside each macro instance', () => {
    const document = compile(
      '<number bind="factor" label="Factor" initial="2">',
      '<use macro="curve" scale="{{ factor }}">',
      '<macro name="curve" params="scale">',
      '<plot label="Scaled line">',
      '$$y = \\mathrm{scale} x$$',
      '</plot>',
      '</macro>',
    );
    const plot = document.nodes.find(node => node.name === 'plot')!;
    const formula = plot.children!.find(node => node.type === 'math')!;
    expect(formula.value).toContain('\\mathrm{scale}');
    expect(formula.macroMathScope?.scale).toBe('@macro:m1:arg:scale');
    expect(document.dependencies?.[plot.id]).toContain('factor');
  });

  it('keeps callback locals separate from macro parameters and passes transformed rows', () => {
    const document = compile(
      '<number bind="amount" label="Amount" initial="4">',
      '<use macro="grid" rows="{{ filter([amount, 2, 4], item > 2) }}" item="{{ amount }}">',
      '<macro name="grid" params="rows, item">',
      '<computed name="score" value="{{ sum(map(rows, item + index)) + item }}">',
      '<data-table label="Grid" rows="{{ map(rows, item + index) }}" key="{{ item }}">',
      '<column label="Result" value="{{ score + item }}">',
      '</data-table>',
      '</macro>',
    );
    const runtime = createLocalRuntime(document);
    try {
      const table = document.nodes.find(node => node.name === 'data-table')!;
      const column = table.children![0];
      const columns = [{ label: 'Result', value: column.attrs!.value.slice(2, -2).trim() }];
      const rowsExpression = table.attrs!.rows.slice(2, -2).trim();
      const readRows = () => {
        const rows = evaluateDataTableRows(runtime, rowsExpression);
        const result = buildDataTableModel({ rows, columns, maxRows: 2, runtime });
        return result.ok && result.model.rows.map(row => row.cells[0].value);
      };
      expect(readRows()).toEqual([17, 18]);
      expect(runtime.setParameter('amount', 6)).toEqual([]);
      expect(readRows()).toEqual([23, 22]);
    } finally {
      runtime.dispose();
    }
  });

  it('charges a lazy transform argument to the stage that first reads it', () => {
    const document = compile(
      '<use macro="readout" wanted="{{ map([1, 2, 3], item + index) }}">',
      '<macro name="readout" params="wanted">',
      '{{ sum(wanted) }}',
      '</macro>',
    );
    const computations = document.computations!;
    const [name] = Object.keys(computations);
    const expressions = new Map([[name, compileExpression(computations[name].source)]]);
    const transaction = createTransformStage();
    const render = createTransformStage();
    const { environment } = evaluateComputations(computations, [name], expressions, {}, {}, new Map(), transaction);
    const read = compileExpression('sum(' + name + ')');
    expect(read.evaluate(environment, render)).toBe(9);
    expect(transaction.work).toBe(0);
    expect(render.work).toBeGreaterThan(0);
    const chargedWork = render.work;
    expect(read.evaluate(environment, render)).toBe(9);
    expect(render.work).toBe(chargedWork);
  });

  it('keeps document item/index and generated row locals in their original scopes', () => {
    const document = compile(
      '<number bind="item" label="Item" initial="4">',
      '<number bind="index" label="Index" initial="8">',
      '<use macro="grid" wanted="{{ item + index }}">',
      '<macro name="grid" params="wanted">',
      '<data-table label="Grid" rows="{{ [1, 2] }}" key="{{ item }}">',
      '<column label="From the caller" value="{{ wanted }}">',
      '<column label="From the row" value="{{ item + index }}">',
      '</data-table>',
      '</macro>',
    );
    const runtime = createLocalRuntime(document);
    try {
      const table = document.nodes.find(node => node.name === 'data-table')!;
      const rows = evaluateDataTableRows(runtime, table.attrs!.rows.slice(2, -2).trim());
      const columns = table.children!.map(node => ({ label: node.attrs!.label, value: node.attrs!.value.slice(2, -2).trim() }));
      for (const [value, expected] of [[4, 12], [9, 17]]) {
        expect(runtime.setParameter('item', value)).toEqual([]);
        const result = buildDataTableModel({ rows, columns, maxRows: 2, runtime });
        expect(result.ok && result.model.rows.map(row => row.cells.map(cell => cell.value))).toEqual([[expected, 1], [expected, 3]]);
      }
    } finally {
      runtime.dispose();
    }
  });

  it('allows a forward definition to arrive while streaming and stops at an expansion budget', () => {
    const call = '<use macro="greeting">';
    const partial = [header, call].join('\n');
    expect(compileLocalStreamingTracked(partial)).toMatchObject({
      result: { ok: true, status: 'partial', diagnostics: [] },
      transientDiagnostics: [expect.objectContaining({ code: 'local.macro.use' })],
    });
    const definition = '<macro name="greeting">\nHello\n</macro>';
    expect(compileLocalStreamingTracked(partial + '\n' + definition)).toMatchObject({ result: { ok: true } });
    const overflow = [header, definition, ...Array<string>(201).fill(call)].join('\n');
    expect(compileLocalStreamingTracked(overflow)).toMatchObject({
      result: { ok: false, diagnostics: [expect.objectContaining({ code: 'local.budget.macro' })] },
    });
  });

  it('keeps local names out of document renames and completes macro calls', () => {
    const definition = '<macro name="seat-card" params="title, capacity" outputs="seats">\n<number bind="seats" label="{{ title }}" max="{{ capacity }}">\n</macro>';
    const source = [header, '<number bind="seats" label="Document seats">', definition, '<use macro="seat-card" title="Room" capacity="{{ seats }}" bind-seats="reserved">'].join('\n');
    const analysis = analyzeLocalSource(source);
    expect(analysis.macros).toEqual([expect.objectContaining({ name: 'seat-card', params: ['title', 'capacity'], outputs: ['seats'] })]);
    expect(analysis.bindings).toEqual([
      expect.objectContaining({ name: 'seats', declarations: [expect.any(Object)], references: [expect.any(Object)] }),
      expect.objectContaining({ name: 'reserved' }),
    ]);
    const body = [header, definition, ''].join('\n');
    const completions = (suffix: string) => completeLocalSource(body + suffix, body.length + suffix.length);
    expect(completions('<use macro="se')).toContainEqual(expect.objectContaining({ label: 'seat-card', kind: 'value' }));
    expect(completions('<use macro="seat-card" title="Room" ')).toEqual([
      expect.objectContaining({ label: 'capacity', kind: 'attribute' }),
      expect.objectContaining({ label: 'bind-seats', kind: 'attribute' }),
    ]);
    expect(completions('<use')).toContainEqual(expect.objectContaining({ insertText: 'use macro="seat-card" title="" capacity="">' }));
  });

  it('recomputes macro scopes after inserting a call in a compile session', () => {
    const create = '<use macro="seat">';
    const first = [header, '<macro name="seat">', '<number bind="n" label="N">', '</macro>', create].join('\n');
    const second = first.replace(header, header + '\n' + create);
    const session = createLocalCompileSession();
    try {
      expect(session.compile(first)).toEqual(compileLocal(first));
      expect(session.compile(second)).toEqual(compileLocal(second));
    } finally { session.dispose(); }
  });

  it('restores public and private values as one transaction against the exact source and configuration', () => {
    const document = compile(
      '<macro name="estimate" outputs="value">',
      '<number bind="limit" initial="2" label="Limit">',
      '<number bind="value" initial="1" max="{{ limit }}" label="Value">',
      '</macro>',
      '<use macro="estimate" bind-value="total">',
    );
    const original = createLocalRuntime(document);
    const restored = createLocalRuntime(document);
    try {
      expect(original.set(document.nodes[0], 10)).toEqual([]);
      expect(original.setParameter('total', 8)).toEqual([]);
      const state = exportLocalState(original);
      const macroState = captureLocalMacroState(original);
      expect(macroState.sourceDigest).toBe('sha256:' + createHash('sha256').update(document.source, 'utf16le').digest('hex'));
      expect(applyLocalState(restored, state, { macroState })).toEqual([]);
      expect(restored.getParameter('total')).toBe(8);
      expect(restored.get(document.nodes[0])).toBe(10);
      expect(restored.snapshot().revision).toBe(1);

      const before = restored.snapshot();
      const [key] = Object.keys(macroState.state);
      expect(applyLocalState(restored, state, { macroState: { ...macroState, state: { [key]: 3 } } })).not.toEqual([]);
      expect(restored.snapshot()).toBe(before);

      const edit = document.source.replace(header, header + '\n<use macro="estimate">');
      for (const result of [compileLocal(edit), compileLocal(document.source, { markdownBreaks: true })]) {
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
        const changed = createLocalRuntime(result.document);
        try {
          expect(applyLocalState(changed, exportLocalState(changed), { macroState })).toEqual([
            expect.objectContaining({ code: expect.stringMatching(/^local\.state\.macro\.(source|config)$/) }),
          ]);
        } finally { changed.dispose(); }
      }
    } finally {
      original.dispose();
      restored.dispose();
    }
  });
});

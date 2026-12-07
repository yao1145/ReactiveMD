import { expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { sameControlRevision } from '../src/local/compilation/control-revision';
import { presentationRevision, samePresentationRevision } from '../src/local/compilation/presentation-revision';
import { createLocalRuntime, localRuntimeNode, updateLocalRuntime } from '../src/local/runtime/runtime';
import {
  compileV2, createCompilerV2Session, createCompilerV2SharedSession, type CompilerV2Result,
} from '../src/local/compiler-v2/compiler';

function success(outcome: CompilerV2Result) {
  if (!outcome.supported || !outcome.result.ok) throw new Error(JSON.stringify(outcome));
  return { work: outcome.work, result: outcome.result, document: outcome.result.document };
}

const flat = (count: number) => Array.from({ length: count }, (_, i) =>
  `<${i % 2 ? 'number' : 'slider'} bind="value${i}" label='Label ${i}' min="0" max="100" initial="10" />`,
).join('\r\n');

it('reuses semantics for same-width and shifting labels while giving callers mutable independent output', () => {
  let source = flat(30);
  const session = createCompilerV2Session(source);
  const first = success(session.compile());
  expect(first.result).toStrictEqual(compileLocal(source));
  first.document.nodes[0].attrs!.label = 'Caller label';
  first.document.nodes[0].range.end = -1;
  first.document.nodes[0].children!.push(first.document.nodes[1]);
  first.document.bindings.value0.nodeIds[0] = 'Caller id';
  first.document.initialState.value0 = -1;
  first.document.kernel!.bindingAttributes!.value0.bind = 'Caller bind';

  for (const [before, insert] of [['Label 11', 'Title 11'], ['Label 17', 'Longer title 17'], ['Longer title 17', 'A']]) {
    const from = source.indexOf(before);
    const to = from + before.length;
    source = source.slice(0, from) + insert + source.slice(to);
    const changed = success(session.edit(from, to, insert));
    expect(changed.work.semantics).toBe('reused');
    expect(changed.work.scannedCodeUnits).toBeLessThan(400);
    expect(changed.result).toStrictEqual(success(compileV2(source)).result);
    expect(changed.result).toStrictEqual(compileLocal(source));
    expect(changed.document.dependencies).toBe(first.document.dependencies);
    expect(Object.isFrozen(changed.document.dependencies)).toBe(true);
    expect(sameControlRevision(first.document, changed.document)).toBe(false);
  }
  expect(success(session.compile()).result).toStrictEqual(compileLocal(source));
});

it('preserves syntax after reuse and reevaluates semantic and invalid edits', () => {
  let source = flat(4);
  const session = createCompilerV2SharedSession(source);
  let previous = success(session.compile());
  for (const [before, insert, semantics] of [
    ['Label 1', 'Longer label', 'reused'],
    ['initial="10"', 'initial="20"', 'evaluated'],
    ['Longer label', 'Label &amp; more', 'evaluated'],
  ]) {
    const from = source.indexOf(before);
    const to = from + before.length;
    source = source.slice(0, from) + insert + source.slice(to);
    const current = success(session.edit(from, to, insert));
    expect(current.work.semantics).toBe(semantics);
    expect(current.result).toStrictEqual(success(compileV2(source)).result);
    expect(current.result).toStrictEqual(compileLocal(source));
    expect(sameControlRevision(previous.document, current.document)).toBe(semantics === 'reused');
    expect(current.document.bindings === previous.document.bindings).toBe(semantics === 'reused');
    previous = current;
  }
  const from = source.indexOf('min="0"');
  const end = from + 'min="0"'.length;
  const insert = 'min="invalid"';
  source = source.slice(0, from) + insert + source.slice(end);
  const invalid = session.edit(from, end, insert);
  expect(invalid).toMatchObject({ supported: true, result: { ok: false }, work: { semantics: 'evaluated' } });
  if (!invalid.supported) throw new Error(invalid.reason);
  expect(invalid.result).toStrictEqual(compileLocal(source));
});

it('keeps shared metadata and unchanged control nodes at scale', () => {
  const source = flat(5_000);
  const session = createCompilerV2SharedSession(source);
  const initial = success(session.compile());
  const before = 'Label 2500';
  const from = source.indexOf(before);
  const changed = success(session.edit(from, from + before.length, 'Title 2500'));
  expect(changed.work).toMatchObject({ semantics: 'reused' });
  expect(changed.work.parsedSpans).toBeLessThan(5);
  expect(changed.document.nodes[2499]).toBe(initial.document.nodes[2499]);
  expect(changed.document.nodes[2500].attrs!.label).toBe('Title 2500');
  expect(changed.document.nodes[2501]).toBe(initial.document.nodes[2501]);
  expect(changed.document.dependencies).toBe(initial.document.dependencies);
  expect(changed.document.kernel).toBe(initial.document.kernel);
  expect(sameControlRevision(initial.document, changed.document)).toBe(true);
});

it('adopts a shared title edit without migrating controls and updates canonical source ranges', () => {
  let source = [
    '<slider bind="amount" label="Amount" initial="2">',
    '## Heading',
    '{{ amount }}',
    '<number bind="counterValue" label="Count" initial="6">',
  ].join('\n\n');
  const session = createCompilerV2SharedSession(source);
  const initial = success(session.compile());
  const runtime = createLocalRuntime(initial.document);
  expect(runtime.setParameters({ amount: 9 })).toEqual([]);
  const state = runtime.snapshot().state;
  const heading = source.indexOf('Heading');
  const title = 'A longer heading';
  source = source.slice(0, heading) + title + source.slice(heading + 'Heading'.length);
  const revised = success(session.edit(heading, heading + 'Heading'.length, title));
  expect(revised.work.semantics).toBe('reused');
  expect(revised.result).toStrictEqual(compileLocal(source));
  expect(samePresentationRevision(initial.document, revised.document)).toBe(true);
  expect(updateLocalRuntime(runtime, revised.document)).toMatchObject({ ok: true, changed: true });
  expect(runtime.snapshot().state).toBe(state);
  expect(runtime.getParameters().amount).toBe(9);
  const shifted = revised.document.nodes.at(-1)!;
  expect(shifted.range.start).toBe(source.indexOf('<number'));
  expect(localRuntimeNode(runtime, shifted.id)).toBe(shifted);

  const attribute = source.indexOf('initial="2"');
  const semantic = success(session.edit(attribute, attribute + 'initial="2"'.length, 'initial="3"'));
  expect(semantic.work.semantics).toBe('evaluated');
  expect(samePresentationRevision(revised.document, semantic.document)).toBe(false);
  expect(updateLocalRuntime(runtime, semantic.document).ok).toBe(true);
  expect(runtime.getParameters().amount).toBe(3);
});

it('retains nested panels and publishes only the edited root as a new presentation', () => {
  let source = [
    '<panel>\n<panel>\n' + flat(4) + '\n</panel>\n</panel>',
    '<panel>\n<slider bind="lastValue" label="Last" initial="2">\n</panel>',
  ].join('\n\n');
  const session = createCompilerV2SharedSession(source);
  const first = success(session.compile());
  expect(first.result).toStrictEqual(compileLocal(source));
  const runtime = createLocalRuntime(first.document);
  expect(runtime.setParameters({ value1: 13 })).toEqual([]);
  const previousRoots = presentationRevision(first.document)!.roots!;
  for (const [before, insert] of [['Label 1', 'Longer nested label'], ['Longer nested label', 'Fresh nested label']]) {
    const from = source.indexOf(before);
    const to = from + before.length;
    source = source.slice(0, from) + insert + source.slice(to);
    const updated = success(session.edit(from, to, insert));
    expect(updated.work.semantics).toBe('reused');
    expect(updated.result).toStrictEqual(compileLocal(source));
    expect(samePresentationRevision(first.document, updated.document)).toBe(true);
    const roots = presentationRevision(updated.document)!.roots!;
    expect(roots[0]).not.toBe(previousRoots[0]);
    expect(roots[1]).toBe(previousRoots[1]);
    expect(updateLocalRuntime(runtime, updated.document).ok).toBe(true);
    expect(runtime.getParameters().value1).toBe(13);
  }
});

it('resets internal bindings after a title edit just as a full runtime update does', () => {
  const source = '## Heading\n\n<slider label="Anonymous" initial="2">';
  const session = createCompilerV2SharedSession(source);
  const initial = success(session.compile());
  const runtime = createLocalRuntime(initial.document);
  const slider = initial.document.nodes[1];
  expect(runtime.set(slider, 9)).toEqual([]);
  const result = success(session.edit(3, 10, 'Longer heading'));
  expect(result.work.semantics).toBe('reused');
  expect(samePresentationRevision(initial.document, result.document)).toBe(false);
  expect(updateLocalRuntime(runtime, result.document).ok).toBe(true);
  expect(runtime.get(result.document.nodes[1])).toBe(2);
});

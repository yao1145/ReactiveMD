import { expect, it } from 'vitest';
import { compileV2, createCompilerV2Session, createCompilerV2SharedSession, type CompilerV2Result } from '../src/compiler/frontends/javascript/compiler';
import { createLocalRuntime, localRuntimeNode, updateLocalRuntime } from '../src/local/runtime/runtime';
import { staticBlockIdentity } from '../src/local/compilation/static-block-identity';
import { walkLocalNodes } from '../src/local/source/source-context';

function success(outcome: CompilerV2Result) {
  if (!outcome.supported || !outcome.result.ok) throw new Error(JSON.stringify(outcome));
  return outcome.result;
}

it('projects static edits with cold-equivalent postorder IDs, values and UTF-16 ranges', () => {
  const lines = Array.from({ length: 80 }, (_, i) => `## Title ${i}\r\n\r\nA **bold** word ${i}.\r\n\r\n- one\r\n- two`);
  let source = lines.join('\r\n\r\n');
  const session = createCompilerV2SharedSession(source);
  const first = success(session.compile());
  const runtime = createLocalRuntime(first.document);
  let previous = first.document;
  for (const [find, insert] of [
    ['Title 35', 'Label 35'], ['Title 1', 'Long title 1'], ['Title 60', 'T'],
    ['**bold** word 10', 'bold word 10'], ['- one\r\n- two', '## Heading'],
    ['A **bold** word 25.', 'A \u{1f642} word'], ['Title 79', ''], ['Title 42', 'Updated\r\n\r\nNew root'],
    ['Heading', 'Heading **strong**'], ['Long title 1', 'Long title 1 again'],
  ]) {
    const offset = source.indexOf(find);
    expect(offset).toBeGreaterThanOrEqual(0);
    source = source.slice(0, offset) + insert + source.slice(offset + find.length);
    const actual = success(session.edit(offset, offset + find.length, insert));
    expect(actual).toStrictEqual(success(compileV2(source)));
    if (find === 'Title 35') {
      expect(actual.document.nodes[0]).toBe(previous.nodes[0]);
      expect(actual.document.nodes.at(-1)).toBe(previous.nodes.at(-1));
    }
    if (find === 'Title 1') {
      expect(actual.document.nodes.at(-1)).not.toBe(previous.nodes.at(-1));
      expect(staticBlockIdentity(actual.document.nodes.at(-1)!)).toBe(staticBlockIdentity(previous.nodes.at(-1)!));
    }
    expect(updateLocalRuntime(runtime, actual.document).ok).toBe(true);
    for (const node of walkLocalNodes(actual.document.nodes)) expect(localRuntimeNode(runtime, node.id)).toBe(node);
    previous = actual.document;
  }
  // The original publication must stay valid through every replacement.
  expect(first.document.source).toBe(lines.join('\r\n\r\n'));
  expect(first).toStrictEqual(success(compileV2(first.document.source)));
});

it('restarts safely across empty, static and reactive output; public results remain independent', () => {
  let source = '';
  const session = createCompilerV2SharedSession(source);
  for (const next of ['hello', '', '   ', '## Title\n\ntext', '<number bind="n" label="N" initial="3">', 'static again', '']) {
    const actual = success(session.edit(0, source.length, next));
    expect(actual).toStrictEqual(success(compileV2(next)));
    source = next;
  }
  const publicSession = createCompilerV2Session('## Hello\n\nText');
  const mutable = success(publicSession.compile());
  mutable.document.nodes[0].children![0].value = 'mutated';
  expect(success(publicSession.compile())).toStrictEqual(success(compileV2('## Hello\n\nText')));
});

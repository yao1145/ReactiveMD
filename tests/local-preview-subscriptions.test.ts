import { describe, expect, it, vi } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime, notifyLocalRuntime, updateLocalRuntime } from '../src/local/runtime/runtime';
import { createLocalBlockSubscriptions } from '../src/react/rendering/document/view-subscriptions';

const source = [
  '<number bind="a" label="A" initial="1">',
  '<number bind="b" label="B" initial="2">',
  '',
  'A: {{ a }}.',
  '',
  'B: {{ b }}.',
].join('\n');

function compile(text: string) {
  const result = compileLocal(text);
  if (!result.ok) throw new Error('Expected successful compilation');
  return result.document;
}

describe('local preview subscriptions', () => {
  it('notifies only matching blocks once per batched change, plus uncertain readers', () => {
    const runtime = createLocalRuntime(compile(source));
    const subscriptions = createLocalBlockSubscriptions(runtime);
    const a = vi.fn(), b = vi.fn(), both = vi.fn(), empty = vi.fn(), wildcard = vi.fn();
    const releases = [
      subscriptions.subscribe(['a'], a),
      subscriptions.subscribe(['b'], b),
      subscriptions.subscribe(['a', 'b'], both),
      subscriptions.subscribe([], empty),
      subscriptions.subscribe(null, wildcard),
    ];
    try {
      expect(runtime.setParameters({ a: 3 })).toEqual([]);
      expect(a).toHaveBeenCalledTimes(1);
      expect(b).not.toHaveBeenCalled();
      expect(both).toHaveBeenCalledTimes(1);
      expect(empty).not.toHaveBeenCalled();
      expect(wildcard).toHaveBeenCalledTimes(1);

      expect(runtime.setParameters({ a: 4, b: 5 })).toEqual([]);
      expect(a).toHaveBeenCalledTimes(2);
      expect(b).toHaveBeenCalledTimes(1);
      expect(both).toHaveBeenCalledTimes(2);
      expect(empty).not.toHaveBeenCalled();
      expect(wildcard).toHaveBeenCalledTimes(2);
    } finally {
      releases.forEach(release => release());
      runtime.dispose();
    }
  });

  it('refreshes every block after a runtime document commit or a subtree reset', () => {
    const first = compile(source);
    const runtime = createLocalRuntime(first);
    const subscriptions = createLocalBlockSubscriptions(runtime);
    const changed = vi.fn(), staticBlock = vi.fn();
    const stopChanged = subscriptions.subscribe(['a'], changed);
    const stopStatic = subscriptions.subscribe([], staticBlock);
    try {
      const next = compile(source.replace('A: {{ a }}.', 'Edited: {{ a }}.'));
      expect(updateLocalRuntime(runtime, next, { notify: false }).ok).toBe(true);
      expect(changed).not.toHaveBeenCalled();
      expect(staticBlock).not.toHaveBeenCalled();
      notifyLocalRuntime(runtime);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(staticBlock).toHaveBeenCalledTimes(1);

      const control = next.nodes.find(node => node.attrs?.bind === 'a')!;
      runtime.reset(control);
      expect(changed).toHaveBeenCalledTimes(2);
      expect(staticBlock).toHaveBeenCalledTimes(2);
      expect(subscriptions.getResetTokens()?.get(control.id)).toBe(1);

      stopChanged();
      expect(runtime.setParameters({ a: 4 })).toEqual([]);
      expect(changed).toHaveBeenCalledTimes(2);
      expect(staticBlock).toHaveBeenCalledTimes(2);
    } finally {
      stopChanged();
      stopStatic();
      runtime.dispose();
    }
  });

  it('preserves cached reset projections across unrelated value writes', () => {
    const document = compile(source);
    const runtime = createLocalRuntime(document);
    const subscriptions = createLocalBlockSubscriptions(runtime);
    try {
      expect(subscriptions.getResetTokens()?.size).toBe(0);
      runtime.reset(document.nodes[0]);
      const tokens = subscriptions.getResetTokens();
      expect(tokens?.get(document.nodes[0].id)).toBe(1);
      expect(runtime.setParameters({ b: 8 })).toEqual([]);
      expect(subscriptions.getResetTokens()).toBe(tokens);
    } finally {
      runtime.dispose();
    }
  });
});

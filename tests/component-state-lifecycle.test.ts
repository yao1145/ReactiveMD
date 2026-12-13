import { describe, expect, it } from 'vitest';
import { compileLocal, createLocalRuntime, updateLocalRuntime, type LocalDocument, type LocalRuntime } from '../src';
import { createLocalConfig, defineLocalComponent } from '../src/sdk';
import { stableNodeKey } from '../src/react/rendering/document/stable-node-key';

const probe = defineLocalComponent({
  id: 'example/state-probe', name: 'state-probe', version: '1.0.0', form: 'leaf',
  protocol: 'reactive-md-component/v1', props: { 'state-key': { kind: 'string' } },
  capabilities: { interactive: true, static: true, ssr: true, offline: true },
});
const config = createLocalConfig({ components: [probe] });

function compile(...blocks: string[]): LocalDocument {
  const source = blocks.map(key => key.startsWith('#') ? key
    : key ? `<state-probe state-key="${key}">` : '<state-probe>').join('\n\n');
  const result = compileLocal(source, { config, strict: true });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

function handle(runtime: LocalRuntime, stateKey: string | undefined, index = 0, definition = probe) {
  const node = runtime.document.nodes.filter(n => n.attrs?.['state-key'] === stateKey)[index];
  if (!node) throw new Error('Missing keyed component');
  return runtime.services!.state.handle({
    nodeId: node.id, component: definition.id, componentVersion: definition.version, stateKey,
  });
}

describe('component state on live document revisions', () => {
  it('isolates positional and ambiguous React slots when switching runtimes', () => {
    const document = compile('same', 'same', '');
    const first = createLocalRuntime(document);
    const second = createLocalRuntime(document);
    try {
      const slots = document.nodes.map((node, i) => stableNodeKey(first, node, i));
      expect(new Set(slots).size).toBe(slots.length);
      for (const [i, node] of document.nodes.entries()) {
        expect(stableNodeKey(first, node, i)).toBe(slots[i]);
        expect(stableNodeKey(second, node, i)).not.toBe(slots[i]);
      }
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it('restores unkeyed slots separately and never lets a duplicate borrow or clear saved progress', () => {
    const document = compile('same', 'same', '', '');
    const runtime = createLocalRuntime(document, { documentId: 'game' });
    try {
      expect(handle(runtime, 'same').save('keyed').ok).toBe(true);
      expect(handle(runtime, undefined).save('left').ok).toBe(true);
      expect(handle(runtime, undefined, 1).save('right').ok).toBe(true);
      const restored = createLocalRuntime(document, {
        documentId: 'game', componentState: runtime.services!.state.snapshot(),
      });
      try {
        expect(handle(restored, 'same').load()?.data).toBe('keyed');
        expect(handle(restored, 'same', 1).load()).toBeNull();
        handle(restored, 'same', 1).clear();
        expect(handle(restored, 'same').load()?.data).toBe('keyed');
        expect(handle(restored, undefined).load()?.data).toBe('left');
        expect(handle(restored, undefined, 1).load()?.data).toBe('right');
      } finally {
        restored.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });

  it('isolates another contract reusing the same tag, key and serial id', () => {
    const previous = compile('one');
    const runtime = createLocalRuntime(previous, { documentId: 'game' });
    try {
      const first = handle(runtime, 'one');
      const slot = stableNodeKey(runtime, previous.nodes[0], 0);
      runtime.reset(previous.nodes[0]);
      expect(first.save(7).ok).toBe(true);
      const saved = runtime.services!.state.snapshot();
      for (const definition of [
        defineLocalComponent({ ...probe, id: 'example/second' }),
        defineLocalComponent({ ...probe, version: '2.0.0' }),
        defineLocalComponent({ ...probe, props: { ...probe.props, title: { kind: 'string' } } }),
      ]) {
        const result = compileLocal(previous.source, { config: createLocalConfig({ components: [definition] }) });
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
        expect(updateLocalRuntime(runtime, result.document).ok).toBe(true);
        expect(stableNodeKey(runtime, runtime.document.nodes[0], 0)).not.toBe(slot);
        expect(runtime.resetToken(runtime.document.nodes[0])).toBe(0);
        expect(first.save(15).ok).toBe(false);
        const current = handle(runtime, 'one', 0, definition);
        expect(current.load()).toBeNull();
        current.clear();
        expect(runtime.services!.state.snapshot()).toEqual(saved);
        const reloaded = createLocalRuntime(result.document, { documentId: 'game', componentState: saved });
        try {
          expect(handle(reloaded, 'one', 0, definition).load()).toBeNull();
        } finally {
          reloaded.dispose();
        }
      }
      expect(updateLocalRuntime(runtime, previous).ok).toBe(true);
      expect(handle(runtime, 'one').load()?.data).toBe(7);
    } finally {
      runtime.dispose();
    }
  });

  it('keeps reset epochs with explicit identities rather than reused serial ids', () => {
    const runtime = createLocalRuntime(compile('one', 'two'));
    try {
      runtime.reset(runtime.document.nodes[0]);
      expect(runtime.resetToken(runtime.document.nodes[0])).toBe(1);
      expect(updateLocalRuntime(runtime, compile('two', 'one')).ok).toBe(true);
      expect(runtime.resetToken(runtime.document.nodes[0])).toBe(0);
      expect(runtime.resetToken(runtime.document.nodes[1])).toBe(1);
    } finally {
      runtime.dispose();
    }
  });

  it('keeps independent saves writable after insertions, reorders, deletion and undo', () => {
    const runtime = createLocalRuntime(compile('one', 'two'), { documentId: 'doc' });
    try {
      const first = handle(runtime, 'one');
      expect(first.save(1).ok).toBe(true);
      expect(handle(runtime, 'two').save(2).ok).toBe(true);

      expect(updateLocalRuntime(runtime, compile('# Intro', 'one', 'two')).ok).toBe(true);
      const shifted = handle(runtime, 'one');
      expect(shifted.duplicate).toBe(false);
      expect(shifted.load()?.data).toBe(1);
      expect(shifted.save(3).ok).toBe(true);
      expect(handle(runtime, 'two').save(4).ok).toBe(true);

      expect(updateLocalRuntime(runtime, compile('# Intro', 'two', 'one')).ok).toBe(true);
      const reordered = handle(runtime, 'one');
      expect(reordered.save(5).ok).toBe(true);
      expect(handle(runtime, 'two').load()?.data).toBe(4);
      expect(shifted.save(99).ok).toBe(false);
      shifted.clear();
      expect(reordered.load()?.data).toBe(5);

      expect(updateLocalRuntime(runtime, compile('# Intro', 'two')).ok).toBe(true);
      expect(reordered.save(99).ok).toBe(false);
      expect(updateLocalRuntime(runtime, compile('# Intro', 'two', 'one')).ok).toBe(true);
      expect(reordered.load()).toBeNull(); // Even when undo reused the numeric node id.
      const restored = handle(runtime, 'one');
      expect(restored.load()?.data).toBe(5);
      expect(restored.save(6).ok).toBe(true);
      expect(runtime.services!.state.diagnostics()).toEqual([]);
    } finally {
      runtime.dispose();
    }
  });

  it('preserves active claims on a rejected revision and rejects actual duplicate writers', () => {
    const runtime = createLocalRuntime(compile('one', 'one'), { documentId: 'doc' });
    try {
      const first = handle(runtime, 'one');
      const duplicate = handle(runtime, 'one', 1);
      expect(duplicate.duplicate).toBe(true);
      expect(duplicate.save(4).ok).toBe(false);
      expect(first.save(3).ok).toBe(true);
      const invalid = { ...compile('two'), syntax: 'remote' } as unknown as LocalDocument;
      expect(updateLocalRuntime(runtime, invalid).ok).toBe(false);
      expect(first.load()?.data).toBe(3);
      expect(updateLocalRuntime(runtime, compile('# Intro', 'one')).ok).toBe(true);
      expect(handle(runtime, 'one').save(5).ok).toBe(true);
      expect(duplicate.save(10).ok).toBe(false);
    } finally {
      runtime.dispose();
    }
  });
});

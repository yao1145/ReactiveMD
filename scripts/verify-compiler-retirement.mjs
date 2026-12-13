import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { exported, identify } from './compiler-soak-package.mjs';

const { compileLocal, createLocalRuntime, startLocalCompileWorker } = await import(exported('reactive-md'));

// Keep controls alive to model a host retaining a disposable. The named and
// legacy documents should not be reachable solely through a retired control.
// WeakRef liveness is diagnostic: a JS engine need not collect on command.
assert.equal(typeof globalThis.gc, 'function', 'Run with node --expose-gc');
const output = resolve(process.argv[2] ?? 'artifacts/compiler-soak/lifecycle.json');
const saved = [];
const storage = {
  read: () => null,
  write: sidecar => saved.push(Object.values(sidecar.records)[0]?.data),
  remove: () => saved.push('clear'),
};
const document = compileLocal('<counter label="N">').document;
const input = { nodeId: document.nodes[0].id, component: 'example/game', componentVersion: '1.0.0' };
const create = () => createLocalRuntime(document, { documentId: 'doc', componentStateStorage: storage });
const first = create();
const old = first.services.state.handle(input);
assert.ok(old.save(1).ok);
first.dispose();
const second = create();
assert.ok(second.services.state.handle(input).save(2).ok);
const lateWrite = old.save(3).ok;
second.dispose();

const references = { legacy: [], named: [] };
const controls = [];
const scope = {
  onmessage: null,
  postMessage(frame) {
    assert.ok(frame.ok && frame.result.ok);
    const group = frame.documentId === undefined ? 'legacy' : 'named';
    references[group].push(new WeakRef(frame.result));
  },
};
for (let i = 0; i < 12; i++) {
  const control = startLocalCompileWorker(scope);
  const source = 'x'.repeat(100_000) + i;
  scope.onmessage({ data: { id: 1, source } });
  scope.onmessage({ data: { id: 2, source, documentId: 'doc', revision: 1 } });
  control.dispose();
  controls.push(control);
  assert.equal(scope.onmessage, null);
}
assert.equal(references.legacy.length, controls.length);
assert.equal(references.named.length, controls.length);
const live = {};
for (let i = 0; i < 6; i++) {
  await turn();
  globalThis.gc();
  for (const [name, refs] of Object.entries(references)) {
    (live[name] ??= []).push(refs.filter(ref => ref.deref()).length);
  }
}
assert.ok(controls.every(control => control.disposed));
// Intermittent storage failures used to keep all 5,000 warnings alive.
// Every write still has to update the in-memory state after a storage fault.
let attempts = 0;
const faulty = createLocalRuntime(document, { documentId: 'sample', componentStateStorage: {
  read: () => null, remove() {},
  write() { if (++attempts % 2 === 0) throw new Error('backend temporarily unavailable ' + attempts); },
} });
const diagnostics = [];
try {
  const state = faulty.services.state;
  const writer = state.handle(input);
  for (let i = 1; i <= 10_000; i++) {
    assert.ok(writer.save(i).ok);
    if (i % 1_000 !== 0) continue;
    await turn(); globalThis.gc();
    await turn(); globalThis.gc();
    const heapUsed = process.memoryUsage().heapUsed;
    const issues = state.diagnostics();
    assert.equal(writer.load().data, i);
    assert.equal(issues.length, 100);
    assert.ok(issues.at(-1).message.endsWith(' ' + i));
    diagnostics.push({ save: i, heapUsed, retained: issues.length, latest: issues.at(-1).message });
  }
} finally { faulty.dispose(); }
assert.equal(lateWrite, false);
assert.deepEqual(saved, [1, 2]);
const report = { status: 'passed', ...identify(), diagnostics, node: process.version, finished: new Date().toISOString(), saved, lateWrite,
  retiredControls: controls.length, observedLiveResults: live, method: '6 forced GCs on separate turns; WeakRef observations only' };
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log('Retired', report.retiredControls, 'legacy/named pairs, final warnings:', diagnostics.at(-1).retained);

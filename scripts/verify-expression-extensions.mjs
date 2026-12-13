// Run after npm run build:lib, or copy into an independent packed consumer.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import {
  compileExpression, compileLocal, createLocalExpressionHost, readLocalPrecompiled,
  serializeLocalPrecompiled, startLocalCompileWorker,
} from 'reactive-md';
import {
  LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL, LOCAL_SDK_VERSION, negotiateLocalExpressionExtensions,
} from 'reactive-md/sdk';

const source = 'subtotal(price) + 1';
const input = { price: 4, rate: 2 };
const unknown = result => {
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(d => d.code.endsWith('expression-unknown-function')));
};

if (isMainThread) {
  const contract = negotiateLocalExpressionExtensions({
    target: 'expression', protocols: [LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL], sdkRange: LOCAL_SDK_VERSION,
    functions: [{ name: 'subtotal', version: '1.0.0', parameters: ['number'], result: 'number',
      dependencies: [{ name: 'rate', kind: 'number' }] }],
  });
  const host = createLocalExpressionHost(contract, {
    subtotal: ([price], { rate }) => price * rate,
  });
  assert.equal(host.compile(source).evaluate(input), 9);
  assert.throws(() => compileExpression(source), /Unknown function/);
  const invalid = compileLocal('{{ subtotal(1) }}', { strict: true });
  unknown(invalid);
  await assert.rejects(serializeLocalPrecompiled(invalid), /compatible final IR/);
  const ordinary = compileLocal('# Standalone');
  assert.ok(ordinary.ok);
  const ir = await serializeLocalPrecompiled(ordinary);
  assert.ok(!ir.includes(contract.key) && !ir.includes('subtotal'));
  assert.ok((await readLocalPrecompiled(ir, ordinary.document.source)).ok);

  // Use a real Worker isolate. Only contract data crosses this boundary.
  const worker = new Worker(new URL(import.meta.url), { workerData: contract });
  const stop = setTimeout(() => { void worker.terminate(); }, 15000);
  try {
    assert.throws(() => worker.postMessage(host), { name: 'DataCloneError' });
    const [reply] = await Promise.race([
      once(worker, 'message'), once(worker, 'exit').then(([code]) => { throw new Error('Early Worker exit: ' + code); }),
    ]);
    assert.deepEqual(reply.dependencies, ['price', 'rate']);
    assert.equal(reply.type, 'number');
    assert.equal(reply.key, contract.key);
    assert.equal(reply.worker.ok, true);
    unknown(reply.worker.result);
    assert.equal(host.compile(source).evaluate(input), 9);
    console.log('PASS typed host, metadata-only Worker, ordinary compiler and precompiled boundaries');
  } finally {
    clearTimeout(stop);
    await worker.terminate();
  }
} else {
  const host = createLocalExpressionHost(workerData);
  const local = host.compile(source);
  assert.throws(() => local.evaluate(input), /no host implementation/);
  const type = local.inferType({ price: 'number', rate: 'number' });
  const scope = {
    onmessage: null,
    postMessage(worker) {
      parentPort.postMessage({ key: host.contract.key, dependencies: local.dependencies, type, worker });
      control.dispose();
    },
  };
  const control = startLocalCompileWorker(scope);
  scope.onmessage({ data: { id: 1, source: '{{ subtotal(1) }}', options: { strict: true } } });
}

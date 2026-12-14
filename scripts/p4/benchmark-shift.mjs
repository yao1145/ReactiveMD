// R4 feasibility: translate an unchanged suffix after a verified first-line
// edit. Include the cost of materializing and copying all public ranges. The
// live compiler still handles ID renumbering, partial overlaps and invalidation.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createLocalCompileSession, p4Shift } from '../../artifacts/p4-rust/experiment-host.mjs';

const out = 'artifacts/p4-rust/';
const binary = readFileSync(out + 'shift.wasm');
const module = new WebAssembly.Module(binary);
const retention = process.argv.includes('--retention');
const smoke = process.argv.includes('--verify') || retention;
if (retention) assert.equal(typeof globalThis.gc, 'function', 'Use node --expose-gc');
const lead = ['Lead.', 'Lead. 🧪', 'Lead. 🧪第二行', 'Lead.字'];
const groups = Array.from({ length: 32 }, (_, i) => [
  '## Experiment ' + i,
  '<slider bind="count' + i + '" label="Sample ' + i + '" initial="2" min="0" max="100">',
  'Result {{ count' + i + ' * 2 }} and [methods][ref].',
  'Sample series ' + i + ': ' + 'The filtered signal was compared with the stable baseline for the matching time interval. '.repeat(13),
  '| Field | Reading |\n| :---- | ------: |\n| alpha | ' + i + ' |\n| beta | {{ count' + i + ' }} |',
  '- fresh reading\n- reference reading\n- delta',
].join('\n\n'));
const body = ['# Repeated analysis', ...groups, '[ref]: https://example.org/base'].join('\n\n');
const sources = {
  shift: ['# Lab 00000', '<slider bind="n" label="Gain" initial="2" min="0" max="100">',
    'Paragraph 00000 with **bold**, *emphasis*, [external][ref], emoji 🧪 and 数学.',
    'Output {{ n * 2 }}.',
    '| Label | Reading |\n| :---- | ------: |\n' + Array.from({ length: 12 }, (_, i) =>
      '| Row ' + i + ' | ' + (i === 6 ? 'cell-0' : i) + ' |').join('\n'),
    ...Array.from({ length: 6 }, (_, i) =>
      '## Group ' + i + '\n\nRead {{ n + ' + i + ' }}; [more][ref].\n\n- red\n- blue\n- green'),
    '[ref]: https://example.org'].join('\n\n'),
  long: body + '\n\n' + 'p'.repeat(Math.max(0, 50_000 - body.length - lead[0].length - 4)),
};

function flatten(node, ranges) {
  ranges.push(node.range.start, node.range.end);
  node.children?.forEach(child => flatten(child, ranges));
}
function project(nodes, delta, packed) {
  let slot = 0;
  function visit(node) {
    const range = packed ? { start: packed[slot++], end: packed[slot++] }
      : { start: node.range.start + delta, end: node.range.end + delta };
    const copy = { ...node, range };
    if (node.children?.length) copy.children = node.children.map(visit);
    return copy;
  }
  return nodes.map(visit);
}

const results = {};
const start = new Date().toISOString();
for (const [name, source] of Object.entries(sources)) {
  const oracle = lead.map(prefix => {
    const session = createLocalCompileSession({ backend: 'v2' });
    try {
      const result = session.compile(prefix + '\n\n' + source, { strict: true, markdownBreaks: true });
      assert.ok(result.ok);
      return result.document.nodes.slice(1);
    } finally { session.dispose(); }
  });
  const nodes = oracle[0], edit = { from: lead[0].length, to: lead[0].length };
  const api = new WebAssembly.Instance(module).exports;
  const setup = performance.now();
  const words = [];
  nodes.forEach(node => flatten(node, words));
  const address = api.prepare(words.length/2);
  assert.ok(address);
  new Uint32Array(api.memory.buffer, address, words.length).set(words);
  const setupMs = performance.now() - setup;
  const variants = {
    current: delta => nodes.map(node => p4Shift(node, 0, 0, 0, edit, delta, true)),
    deferred: delta => project(nodes, delta),
    packed: delta => {
      const pointer = api.translate(delta);
      if (!pointer) throw Error('Invalid translation');
      return project(nodes, delta, new Uint32Array(api.memory.buffer, pointer, words.length));
    },
  };
  const samples = [];
  for (const fn of Object.values(variants)) {
    for (const [i,prefix] of lead.entries()) assert.deepStrictEqual(fn(prefix.length-lead[0].length), oracle[i], name);
  }
  assert.equal(api.translate(-1_000_000), 0);
  assert.ok(api.translate(1));
  if (!smoke) {
    const keys = Object.keys(variants);
    for (let block = -1; block < 3; block++) {
      for (let i=0; i<(block < 0 ? 5 : 21); i++) {
        const offset = (i + block + 3) % 3;
        const delta = lead[1+i%3].length - lead[0].length;
        for (const key of [...keys.slice(offset), ...keys.slice(0,offset)]) {
          const before = performance.now();
          const shifted = variants[key](delta);
          const published = performance.now();
          const sent = structuredClone(shifted);
          const after = performance.now();
          assert.equal(sent.at(-1).range.end, nodes.at(-1).range.end + delta);
          if (block >= 0) samples.push({ key, block, i, delta, translate: published-before, total: after-before });
        }
      }
    }
  }

  const checkpoints = {};
  if (retention) {
    for (const [key, fn] of Object.entries(variants)) {
      let latest;
      const metrics = [];
      for (let i=1; i<=10_000; i++) {
        const slot = i % lead.length;
        latest = fn(lead[slot].length - lead[0].length);
        assert.equal(latest.at(-1).range.end, oracle[slot].at(-1).range.end);
        if (i % 1000 !== 0) continue;
        assert.deepStrictEqual(latest, oracle[slot]);
        globalThis.gc();
        metrics.push({ i, heap: process.memoryUsage().heapUsed, linear: api.memory.buffer.byteLength });
      }
      checkpoints[key] = metrics;
    }
  }
  const quantiles = {};
  for (const key of Object.keys(variants)) {
    quantiles[key] = {};
    for (const field of ['translate', 'total']) {
      const list = samples.filter(row => row.key === key).map(row => row[field]).sort((a,b)=>a-b);
      quantiles[key][field] = list[Math.ceil(.95 * list.length)-1];
    }
  }
  results[name] = {
    length: source.length+lead[0].length+2, digest: createHash('sha256').update(source).digest('hex'),
    ranges: words.length/2, uploadBytes: words.length*4, linearBytes: api.memory.buffer.byteLength,
    setupMs, checkpoints, quantiles, samples,
  };
  console.log(name, words.length/2, JSON.stringify(quantiles));
}
if (!smoke || retention) writeFileSync(out + (retention ? 'shift-retention.json' : 'shift.json'), JSON.stringify({
  start, end: new Date().toISOString(), wasm: binary.byteLength, gzip: gzipSync(binary).byteLength, results,
}) + '\n');

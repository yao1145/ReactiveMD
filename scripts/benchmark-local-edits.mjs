import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { fixture } from './benchmark-compiler-stress.mjs';

const flag = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const current = await import('reactive-md');
const baselinePath = flag('baseline');
const baseline = baselinePath ? await import(pathToFileURL(resolve(baselinePath)).href) : undefined;
const output = resolve(flag('out', 'artifacts/benchmark-local-edits.json'));
const filter = new RegExp(flag('case', '.*'));
const samples = Number(flag('samples', '24'));
const warmups = 6;
assert.ok(Number.isSafeInteger(samples) && samples > 0);

function revisions(source, marker, count) {
  const position = source.indexOf(marker, Math.floor(source.length / 2));
  assert.notEqual(position, -1);
  let previous = marker;
  return Array.from({ length: count }, (_, index) => {
    // Type repeatedly in an interior paragraph. No source is used twice.
    const word = (index + 36).toString(36);
    const next = `edited${word}${['', '', ' characters', ' character'][index % 4]}`;
    const sizeChanged = next.length !== previous.length;
    source = source.slice(0, position) + next + source.slice(position + previous.length);
    previous = next;
    return { source, sizeChanged };
  });
}

function timing(values) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return { medianMs: sorted[Math.ceil(sorted.length * 0.5) - 1], p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] };
}

function canonical(result) {
  const ids = new Map();
  const visit = nodes => {
    for (const node of nodes ?? []) {
      ids.set(node.id, `node-${ids.size}`);
      visit(node.children);
    }
  };
  visit(result.document.nodes);
  return JSON.parse(JSON.stringify(result), (_key, value) => {
    if (typeof value === 'string') return ids.get(value) ?? value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [ids.get(key) ?? key, entry]));
    }
    return value;
  });
}

const cases = [
  ['paragraphs', 5000, 'word'],
  ['formatted-paragraphs', 100, 'ordinary'],
  ['formatted-paragraphs', 1000, 'ordinary'],
  ['article', 600, 'explanatory'],
  ['article-loose', 600, 'explanatory', { strict: false }],
];
const results = [];
for (const [kind, size, marker, options] of cases) {
  const name = `${kind}-${size}`;
  if (!filter.test(name)) continue;
  const source = fixture(kind.replace(/-loose$/, ''), size).trimEnd();
  const edits = revisions(source, marker, warmups + samples);
  assert.equal(new Set(edits.map(edit => edit.source)).size, edits.length);
  const sessions = [
    ['session', current.createLocalCompileSession(), 'compile'],
    ['preview', current.createLocalCompileSession(), 'compileShared'],
    ...(baseline ? [
      ['baselineSession', baseline.createLocalCompileSession(), 'compile'],
      ['baselinePreview', baseline.createLocalCompileSession(), 'compileShared'],
    ] : []),
  ];
  const measurements = { full: [], ...Object.fromEntries(sessions.map(([label]) => [label, []])) };
  try {
    for (const [, session, method] of sessions) assert.ok(session[method](source, options).ok);
    for (const [index, edit] of edits.entries()) {
      const runs = [
        ['full', () => current.compileLocal(edit.source, options)],
        ...sessions.map(([label, session, method]) => [label, () => session[method](edit.source, options), session]),
      ];
      const order = index % runs.length;
      const compiled = {};
      for (const [label, run, session] of [...runs.slice(order), ...runs.slice(0, order)]) {
        const started = performance.now();
        const result = run();
        const elapsed = performance.now() - started;
        assert.ok(result.ok, JSON.stringify(result.diagnostics));
        assert.equal(result.document.source, edit.source);
        compiled[label] = result;
        if (index >= warmups) measurements[label].push({ elapsed, sizeChanged: edit.sizeChanged, mode: session?.stats.mode });
      }
      if (index === warmups - 1 || index === edits.length - 1) {
        const expected = canonical(compiled.full);
        for (const [label] of sessions) assert.deepEqual(canonical(compiled[label]), expected);
      }
    }
  } finally {
    for (const [, session] of sessions) session.dispose();
  }
  const timings = Object.fromEntries(Object.entries(measurements).map(([label, entries]) => [label, {
    ...timing(entries.map(entry => entry.elapsed)),
    replacements: timing(entries.filter(entry => !entry.sizeChanged).map(entry => entry.elapsed)),
    insertionsAndDeletions: timing(entries.filter(entry => entry.sizeChanged).map(entry => entry.elapsed)),
    incremental: entries.filter(entry => entry.mode === 'incremental').length,
  }]));
  const summary = { name, size, options, sourceCharacters: source.length, timings };
  results.push(summary);
  console.log(JSON.stringify(summary));
}
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({
  generatedAt: new Date().toISOString(), node: process.version, cpu: cpus()[0]?.model, baselinePath, warmups, samples,
  methodology: 'Unique interior edits with rotated run order after warmup. Preview uses the persistent compiler result shared with the Worker. Session includes the public snapshot copy. Timings exclude Worker transport and browser rendering.',
  results,
}, null, 2));

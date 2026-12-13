#!/usr/bin/env node
// Run from a checkout with dependencies installed. An optional --baseline-root=<checkout>
// compares against that checkout; only an external historical checkout can supply V1.
// RMD_COMPILER_BENCH_COLD and RMD_COMPILER_BENCH_HOT set sample counts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture } from './benchmark-compiler-stress.mjs';
import { javascriptCompilerPath, externalBaselineEngine } from './benchmark-compiler-checkout.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const corpus = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/compiler-v2-corpus.json'), 'utf8'));
const scenarios = corpus.traces.map(trace => {
  if (!trace.paddingParagraphs) return trace;
  const blocks = trace.source.split('\n\n');
  const gaps = blocks.length - 1;
  const padded = blocks.flatMap((block, index) => {
    if (index === gaps) return [block];
    const first = Math.floor(index * trace.paddingParagraphs / gaps);
    const end = Math.floor((index + 1) * trace.paddingParagraphs / gaps);
    const padding = Array.from({ length: end - first }, (_, i) => `Reference paragraph ${first + i + 1}.`);
    return [block, ...padding];
  });
  return { ...trace, source: padded.join('\n\n') };
});

if (process.argv.includes('--stress') || process.argv[2] === '--worker') {
  scenarios.push({
    name: '600-section mixed article',
    source: fixture('article', 600),
    edits: [
      { before: 'label="Parameter"', insert: 'label="Parameter name"' },
      { before: ' n * 301 ', insert: ' n * 301 + 1 ' },
      { before: '## Section 599\n', insert: '## Revised section 599\n' },
    ],
  }, {
    name: '1,000-row reactive table',
    source: fixture('table', 1_000),
    edits: [
      { before: '| Item 501 |', insert: '| Revised item 501 |' },
      { before: ' n * 502 ', insert: ' n * 502 + 1 ' },
    ],
  });
}

function samples(name, fallback) {
  const count = Number(process.env[name] ?? fallback);
  assert.ok(Number.isSafeInteger(count) && count > 0, `${name} must be a positive integer`);
  return count;
}

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const percentile = fraction => sorted[Math.ceil(fraction * sorted.length) - 1];
  return { medianMs: percentile(0.5), p95Ms: percentile(0.95), samplesMs: times };
}

function reportOutcome(version, outcome, source, step) {
  if (version === 'v1' || outcome.supported) {
    const result = version === 'v1' ? outcome : outcome.result;
    assert.equal(typeof result.ok, 'boolean');
    if (result.ok) assert.equal(result.document.source, source);
    return {
      status: 'measured',
      outcome: result.ok ? 'ok' : 'diagnostics',
      ...(version === 'v2' && { parserWork: outcome.work }),
    };
  }
  assert.ok(Number.isInteger(outcome.offset) && outcome.offset >= 0 && outcome.offset <= source.length);
  assert.ok(outcome.reason.trim());
  return { status: 'unsupported', step, offset: outcome.offset, reason: outcome.reason };
}

async function worker(mode, version, bundle, scenarioIndex, hotCount) {
  const scenario = scenarios[scenarioIndex];
  const { source, options } = scenario;
  const started = performance.now();
  const entry = await import(pathToFileURL(bundle).href);
  const importMs = performance.now() - started;
  if (mode === 'cold') {
    const compile = version === 'v1' ? entry.compileLocal : entry.compileV2;
    const start = performance.now();
    const result = compile(source, options);
    const firstCompileMs = performance.now() - start;
    const outcome = reportOutcome(version, result, source, 'first compile');
    if (outcome.status !== 'measured') return { ...outcome, importMs };
    const compiled = version === 'v1' ? result : result.result;
    const fingerprint = createHash('sha256').update(JSON.stringify(compiled, (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
        : value)).digest('hex');
    return { ...outcome, importMs, firstCompileMs, fingerprint };
  }

  const times = scenario.edits.map(() => []);
  const lastEdits = [];
  let initialSession;
  const warmups = 3;
  const unsupported = new Map();
  for (let sample = 0; sample < hotCount + warmups; sample += 1) {
    const start = performance.now();
    const session = version === 'v1' ? entry.createLocalCompileSession() : entry.createCompilerV2Session(source, options);
    try {
      const first = version === 'v1' ? session.compile(source, options) : session.compile();
      const sessionMs = performance.now() - start;
      const outcome = reportOutcome(version, first, source, 'initial session compile');
      initialSession ??= outcome.status === 'measured' ? { ...outcome, ms: sessionMs } : outcome;
      if (outcome.status === 'unsupported') unsupported.set(outcome.step, outcome);
      let revision = source;
      for (const [index, { before, insert }] of scenario.edits.entries()) {
        const from = revision.indexOf(before);
        assert.ok(from >= 0 && revision.lastIndexOf(before) === from, `Invalid edit in ${scenario.name}: ${before}`);
        const to = from + before.length;
        revision = revision.slice(0, from) + insert + revision.slice(to);
        const begin = performance.now();
        const edit = version === 'v1' ? session.compile(revision, options) : session.edit(from, to, insert);
        const editMs = performance.now() - begin;
        const outcome = reportOutcome(version, edit, revision, `edit ${index + 1}`);
        if (outcome.status === 'unsupported') unsupported.set(outcome.step, outcome);
        else if (sample >= warmups) {
          times[index].push(editMs);
          lastEdits[index] = outcome;
          if (version === 'v1') {
            const { mode, compiledBlocks, reusedBlocks, compiledCharacters, fallbackReason } = session.stats;
            lastEdits[index].sessionWork = { mode, compiledBlocks, reusedBlocks, compiledCharacters, fallbackReason };
          }
        }
      }
    } finally {
      session.dispose?.();
    }
  }
  return {
    status: unsupported.size ? 'unsupported' : 'measured',
    warmups,
    measuredPasses: hotCount,
    initialSession,
    edits: times.map((values, index) => unsupported.get(`edit ${index + 1}`) ?? {
      ...lastEdits[index], step: `edit ${index + 1}`, ...stats(values),
    }),
    unsupported: [...unsupported.values()],
  };
}

async function bundleTo(rolldown, checkout, input, name, directory) {
  const file = path.join(directory, `${name}.mjs`);
  const bundle = await rolldown({ input: path.join(checkout, input), platform: 'node' });
  try {
    const { output } = await bundle.write({ file, format: 'esm', minify: false, codeSplitting: false });
    if (name === 'v2') {
      const modules = output.flatMap(item => item.type === 'chunk' ? Object.keys(item.modules) : []);
      const normalized = modules.map(id => id.replaceAll('\\', '/'));
      assert.ok(normalized.some(id => id.endsWith('/src/compiler/core/syntax/document-parser.ts')));
      assert.ok(normalized.every(id => !id.endsWith('/src/local/compilation/session/incremental.ts')),
        'The V2 compiler bundle must compile independently of the block-index session');
    }
  } finally {
    await bundle.close();
  }
  return file;
}

function subprocess(mode, version, bundle, index, hotCount) {
  const child = spawnSync(process.execPath, [script, '--worker', mode, version, bundle, String(index), String(hotCount)], {
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

function checkoutHead(directory) {
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' });
  return git.status === 0 ? git.stdout.trim() : null;
}

async function run() {
  const { rolldown } = await import('rolldown');
  const baselineArgument = process.argv.find(argument => argument.startsWith('--baseline-root='));
  const baselinePath = baselineArgument?.slice('--baseline-root='.length);
  if (baselineArgument) assert.ok(baselinePath, '--baseline-root requires a checkout path');
  const baselineRoot = baselinePath ? path.resolve(baselinePath) : undefined;
  const override = process.argv.find(argument => argument.startsWith('--baseline-version='))?.slice('--baseline-version='.length);
  assert.ok(override === undefined || baselineRoot, 'Pass --baseline-root when overriding the baseline engine');
  const baselineVersion = baselineRoot ? externalBaselineEngine(baselineRoot, root, override) : undefined;
  assert.ok(!process.argv.includes('--baseline') || baselineRoot, 'Pass --baseline-root for a baseline-only run');
  const coldCount = samples('RMD_COMPILER_BENCH_COLD', 5);
  const hotCount = samples('RMD_COMPILER_BENCH_HOT', 15);
  const directory = mkdtempSync(path.join(tmpdir(), 'rmd-compiler-v2-bench-'));
  try {
    const entries = [];
    if (baselineVersion === 'v1') {
      const cold = await bundleTo(rolldown, baselineRoot, 'src/local/compilation/compiler.ts', 'external-baseline-cold', directory);
      const editor = await bundleTo(rolldown, baselineRoot, 'src/local/compilation/session/incremental.ts', 'external-baseline-editor', directory);
      entries.push({ role: 'baseline', version: baselineVersion, cold, editor });
    } else if (baselineVersion === 'v2') {
      const file = await bundleTo(rolldown, baselineRoot, javascriptCompilerPath(baselineRoot), 'external-baseline-checkpoint', directory);
      entries.push({ role: 'baseline', version: baselineVersion, cold: file, editor: file });
    }
    if (!process.argv.includes('--baseline')) {
      const file = await bundleTo(rolldown, root, javascriptCompilerPath(root), 'v2', directory);
      entries.push({ role: 'candidate', version: 'v2', cold: file, editor: file });
    }
    const results = scenarios.map((scenario, index) => {
      const coldRuns = entries.map(() => []);
      // Alternate version order to reduce systematic drift across subprocesses.
      for (let pass = 0; pass < coldCount; pass += 1) {
        const order = entries.map((_, i) => i);
        if (pass % 2) order.reverse();
        for (const i of order) {
          const { version, cold } = entries[i];
          coldRuns[i].push(subprocess('cold', version, cold, index, hotCount));
        }
      }
      const reference = coldRuns[0][0].fingerprint;
      for (const runs of coldRuns) {
        for (const run of runs) {
          if (run.status === 'measured') assert.equal(run.fingerprint, reference, scenario.name + ' cold IR');
        }
      }
      return {
        scenario: scenario.name,
        sourceCodeUnits: scenario.source.length,
        editCount: scenario.edits.length,
        engines: entries.map(({ role, version, editor }, i) => {
          const runs = coldRuns[i];
          const unsupported = runs.filter(run => run.status === 'unsupported');
          return {
            role, version,
            entryBytes: statSync(entries[i].cold).size,
            freshImport: stats(runs.map(run => run.importMs)),
            firstCompile: unsupported.length
              ? { status: 'unsupported', samples: unsupported.map(({ importMs, ...outcome }) => outcome) }
              : { status: 'measured', outcome: runs[0].outcome, parserWork: runs[0].parserWork, ...stats(runs.map(run => run.firstCompileMs)) },
            editor: subprocess('editor', version, editor, index, hotCount),
          };
        }),
      };
    });
    return {
      fixtureReference: corpus.baseline,
      baselineReference: baselineRoot ? checkoutHead(baselineRoot) : null,
      candidateReference: entries.some(entry => entry.role === 'candidate') ? checkoutHead(root) : null,
      baselineVersion,
      baselineSource: baselineRoot,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model,
      coldProcessRunsPerEngineAndScenario: coldCount,
      methodology: 'Unminified Node bundles of compiler source entries. Each import and first compile pair runs in a fresh Node process. Each editor pass replays the same UTF-16 edits on a persistent session. Hot samples include compile result publication. Timings exclude bundling, process launch, and edit construction.',
      results,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const [, , flag, mode, version, bundle, index, hotCount] = process.argv;
const report = flag === '--worker'
  ? await worker(mode, version, bundle, Number(index), Number(hotCount))
  : await run();
console.log(JSON.stringify(report, null, flag === '--worker' ? 0 : 2));

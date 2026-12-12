import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const current = process.env.RMD_V3_CURRENT_DIR
  ? pathToFileURL(resolve(process.env.RMD_V3_CURRENT_DIR) + sep)
  : new URL('../artifacts/compiler-v3/', import.meta.url);
const previous = process.env.RMD_V3_BASELINE_DIR;
const main = process.env.RMD_V2_MAIN_DIR;
const builds = {
  ...(main && { main: pathToFileURL(resolve(main) + sep) }),
  v2: current,
  ...(previous && { before: pathToFileURL(resolve(previous) + sep) }),
  v3: current,
};

// Timings stop before normalization. Include the full document, ranges,
// diagnostics and status; distinguish a missing key from explicit undefined.
function fingerprint(result) {
  const stable = JSON.stringify(result, (_key, value) => {
    if (value === undefined) return ['__undefined__'];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]]));
  });
  return createHash('sha256').update(stable).digest('hex');
}

async function measure(version, path) {
  const source = path ? readFileSync(path, 'utf8') :
    Array.from({ length: 1200 }, (_, i) => '## Section ' + i + '\n\n' + '中文段落和普通文本。'.repeat(12)).join('\n\n');
  const build = builds[version];
  const v2 = version === 'v2' || version === 'main';
  Buffer.byteLength(source);
  const start = performance.now();
  const api = await import(new URL(v2 ? 'compiler-v2.js' : 'compiler-v3-cold.js', build));
  const imported = performance.now();
  const session = v2 ? api.createLocalCompileSession() : undefined;
  const wasm = session ? undefined : new WebAssembly.Module(readFileSync(new URL('compiler-v3.wasm', build)));
  const ready = performance.now();
  const { result, route, stages, semanticRoute } = session
    ? { result: session.compileShared(source, undefined, 'final', true), route: 'v2', stages: session.stats.stages }
    : await api.compileColdV3(wasm, source, undefined, 'final');
  const done = performance.now();
  const maxRssMiB = process.resourceUsage().maxRSS / 1024;
  if (!result.ok) throw new Error('Expected a valid document for the cold benchmark');
  if (session) {
    assert.equal(session.stats.reusedBlocks, 0);
    assert.equal(session.stats.compiledCharacters, source.length);
    session.dispose();
  }
  return {
    hash: fingerprint(result), route, semanticRoute: semanticRoute ?? (v2 ? 'v2' : 'legacy-v3'), length: source.length, importMs: imported - start, initMs: ready - imported,
    planned: stages.planned, parseMs: stages.parseMs, semanticMs: stages.semanticMs, publicationMs: stages.publicationMs ?? stages.staticProjectionMs,
    assemblyMs: stages.assemblyMs, directMs: stages.directMs, scanMs: stages.scanMs, projectionMs: stages.projectionMs,
    ...Object.fromEntries(Object.entries(stages).filter(([name]) => name.startsWith('core.'))),
    compileMs: done - ready, totalMs: done - start, maxRssMiB,
    // Counterfactual stage floors are computed per sample, never by
    // subtracting medians. Keep all work and validation in the timed run.
    ...(stages.projectionMs !== undefined && stages.semanticMs !== undefined && {
      totalWithoutProjectionMs: done - start - stages.projectionMs,
      totalWithoutSemanticsMs: done - start - stages.semanticMs,
      compileWithoutProjectionMs: done - ready - stages.projectionMs,
      compileWithoutSemanticsMs: done - ready - stages.semanticMs,
      compileOtherMs: done - ready - stages.projectionMs - stages.semanticMs,
    }),
  };
}

function sample(version, path) {
  const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child', version, path], {
    encoding: 'utf8', windowsHide: true,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout);
}

function summarize(version, runs) {
  const { hash, route, semanticRoute, length, ...metrics } = runs[0];
  if (runs.some(row => row.route !== route || row.semanticRoute !== semanticRoute || row.length !== length || row.hash !== hash)) throw new Error('Inconsistent samples');
  return [50, 95].map(percentile => {
    const row = { version, route, semanticRoute, length, percentile };
    for (const key of Object.keys(metrics)) {
      const values = runs.map(run => run[key]).sort((a, b) => a - b);
      row[key] = Number(values[Math.ceil(values.length * percentile / 100) - 1].toFixed(2));
    }
    return row;
  });
}

if (process.argv[2] === '--child') {
  console.log(JSON.stringify(await measure(process.argv[3], process.argv[4])));
} else {
  const count = Number(process.argv[2] ?? 20);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Expected a positive sample count');
  const paths = process.argv.slice(3);
  if (!process.env.RMD_V3_TARGETS_ONLY || !paths.length) paths.unshift('');
  for (const path of paths) {
    const versions = Object.keys(builds);
    const runs = Object.fromEntries(versions.map(key => [key, []]));
    let expected;
    for (let i = 0; i < count; i++) {
      // Rotate which build gets the first slot to reduce order bias.
      for (let slot = 0; slot < versions.length; slot++) {
        const version = versions[(i + slot) % versions.length];
        const row = sample(version, path);
        expected ??= row.hash;
        assert.equal(row.hash, expected, 'IR/diagnostic mismatch: ' + path + ' ' + version);
        runs[version].push(row);
      }
    }
    console.log(path || 'Generated prose', count, 'processes per version');
    if (process.env.RMD_V3_RAW) console.log(JSON.stringify({ path, runs }));
    const rows = versions.flatMap(version => summarize(version, runs[version]));
    console.log('IR + diagnostics:', expected);
    if (process.env.RMD_V3_JSON) console.log(JSON.stringify(rows));
    else console.table(rows);
  }
}

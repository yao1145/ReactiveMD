import { readFile, appendFile } from 'node:fs/promises';

const [, , compilePath, renderPath] = process.argv;
if (!compilePath || !renderPath) throw new Error('Usage: report-v2-performance.mjs <compile.json> <render.json>');
const compile = JSON.parse(await readFile(compilePath, 'utf8'));
const render = JSON.parse(await readFile(renderPath, 'utf8'));
const rows = [];
// Historical reports used engine-specific keys. A current main may use the
// same compiler as the candidate; preserve the two checkout identities.
const baselineReference = compile.baselineReference ?? compile.v1Reference;
const candidateReference = compile.candidateReference ?? compile.v2Reference;
const [baselineKey, candidateKey] = render.versions.baseline ? ['baseline', 'candidate'] : ['v1', 'v2'];
for (const [key, head] of [[baselineKey, baselineReference], [candidateKey, candidateReference]]) {
  if (typeof head !== 'string' || head !== render.versions[key]?.head) {
    throw new Error('Compile and render must report the same verified ' + key + ' commit');
  }
}
function compare(scenario, metric, main, candidate, p50, p95) {
  if (![main?.[p50], main?.[p95], candidate?.[p50], candidate?.[p95]].every(Number.isFinite)) {
    throw new Error('Missing timing samples for ' + scenario + ' / ' + metric);
  }
  rows.push({ scenario, metric, main: [main[p50], main[p95]], candidate: [candidate[p50], candidate[p95]] });
}
for (const run of compile.results) {
  const main = run.engines.find(e => e.role === 'baseline') ?? run.engines.find(e => e.version === 'v1');
  const candidate = run.engines.find(e => e.role === 'candidate') ?? run.engines.find(e => e.version === 'v2');
  for (const [name, a, b] of [['cold import', main.freshImport, candidate.freshImport],
    ['first compile', main.firstCompile, candidate.firstCompile]]) {
    compare(run.scenario, name, a, b, 'medianMs', 'p95Ms');
  }
  main.editor.edits.forEach((edit, i) => {
    if (edit.status !== 'measured') throw new Error('Unmeasured baseline edit in ' + run.scenario);
    compare(run.scenario, 'compile edit ' + (i + 1), edit, candidate.editor.edits[i], 'medianMs', 'p95Ms');
  });
}
for (const run of render.cases) {
  for (const phase of ['initial', 'edits']) {
    for (const [name, key] of [['DOM commit', 'sourceToCommitMs'], ['frame proxy', 'sourceToFrameMs']]) {
      compare(run.name, phase + ' ' + name, run[baselineKey][phase][key], run[candidateKey][phase][key], 'median', 'p95');
    }
  }
}
const fmt = values => values.map(x => x.toFixed(2)).join(' / ');
const lines = ['## ReactiveMD V2 vs main (ms)', '',
  'main: ' + baselineReference + '; candidate: ' + candidateReference, '',
  'Each cell is P50 / P95. Frame is a scheduling proxy. Identical fixtures and machine; compare the distribution, not single runs.', '',
  '| Fixture | Metric | main | V2 | Watch |', '| --- | --- | ---: | ---: | --- |'];
for (const row of rows) {
  const flags = [];
  for (const [i, percentile] of ['P50', 'P95'].entries()) {
    const a = row.main[i], b = row.candidate[i];
    if (b >= a * 1.25 && b - a >= 5) flags.push(percentile);
  }
  lines.push('| ' + row.scenario + ' | ' + row.metric + ' | ' + fmt(row.main)
    + ' | ' + fmt(row.candidate) + ' | ' + flags.join(', ') + ' |');
  if (flags.length) console.log('::warning::V2 ' + flags.join('/') + ' regression: '
    + row.scenario + ' / ' + row.metric + ' (' + fmt(row.main) + ' → ' + fmt(row.candidate) + ' ms)');
}
lines.push('', 'Warnings require both ≥25% and ≥5 ms regression. Timing warnings are not failures on hosted runners.');
const report = lines.join('\n') + '\n';
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
else process.stdout.write(report);

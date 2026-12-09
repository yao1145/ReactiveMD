import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { fixture } from './benchmark-compiler-stress.mjs';

const self = fileURLToPath(import.meta.url);
const arg = name => process.argv.find(x => x.startsWith('--' + name + '='))?.split(/=(.*)/s)[1];
function mixed(size, rich) {
  return '# Interactive science notebook\n\n' + Array.from({ length: size }, (_, i) => [
    '## Experiment ' + i,
    ('A **local** document combines observations, authored Markdown, and reusable interactive controls for analysis. ').repeat(4),
    '<panel title="Run ' + i + '">',
    '<slider bind="gain' + i + '" label="Gain" initial="2" min="0" max="100">',
    '<input bind="label' + i + '" label="Observation" initial="Signal">',
    '<toggle bind="show' + i + '" label="Show signal" initial="true">',
    '<select bind="mode' + i + '" label="Mode" initial="a">\n<option value="a">Alpha</option>\n<option value="b">Beta</option>\n</select>',
    '<badge tone="success">Run complete</badge>',
    '<alert title="Note">\nCompare the observed and computed values.\n</alert>',
    '</panel>',
    '<table label="Results">\n| Item | Value |\n| --- | --- |\n| Signal | {{ gain' + i + ' * 5 }} |\n</table>',
    '<validation when="{{ gain' + i + ' < 0 }}" fields="gain' + i + '" message="Gain cannot be negative">',
    '<tabs label="Results">\n<tab label="Measured">Signal measures {{ gain' + i + ' }}.</tab>\n<tab label="Model">Prediction.</tab>\n</tabs>',
    '<chart title="Results">\n| Category | Value |\n| --- | ---: |\n| A | 1 |\n| B | 2 |\n</chart>',
    '<plot min="0" max="10" label="Line">\n$$ y = x $$\n</plot>',
    '<diagram label="Flow">\n<node id="a' + i + '" label="Alpha">A</node>\n<node id="b' + i + '" label="Beta">B</node>\n<edge from="a' + i + '" to="b' + i + '">\n</diagram>',
    rich && '<data-table label="Samples" rows="{{ [1, 2, 3] }}" key="{{ item }}" max-rows="3">\n<column label="Value" value="{{ item }}">\n</data-table>',
    rich && 'A [cross reference][source] remains valid when defined after the whole document.',
  ].filter(Boolean).join('\n\n')).join('\n\n') + (rich ? '\n\n[source]: https://example.com "Source"' : '');
}
const cases = {
  'interactive-mixed': () => mixed(12, false),
  'interactive-with-references': () => mixed(20, true),
  'interactive-with-references-26': () => mixed(26, true),
  'interactive-with-references-40': () => mixed(40, true),
  'article-600': () => fixture('article', 600),
  'reactive-table-1000': () => fixture('table', 1000),
};
// The optional 40-section fixture may exceed the old parser's default work
// budget. Keep it out of A/B timing unless both entries accept the same input.
const picked = (arg('cases') ?? Object.keys(cases).filter(name => !name.endsWith('-40')).join(',')).split(',');
assert(picked.length > 0 && picked.every(name => Object.hasOwn(cases, name)), 'Unknown fixture');
const entry = moduleRoot => resolve(moduleRoot, 'reactive-md-compiler-session.js');
const fingerprint = result => createHash('sha256').update(JSON.stringify(result, (key, value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]]));
})).digest('hex');

async function sample(module, name, profilePath) {
  const { createCompilerV2CompileSession } = await import(pathToFileURL(module).href);
  const source = cases[name]();
  Buffer.byteLength(source); // Materialize fixture before timing.
  const options = { strict: true };
  const profile = profilePath && new Session();
  if (profile) {
    profile.connect();
    await profile.post('Profiler.enable');
    await profile.post('Profiler.setSamplingInterval', { interval: 100 });
    await profile.post('Profiler.start');
  }
  const start = performance.now();
  let result;
  let stats;
  for (let i = 0; i < (profile ? 5 : 1); i++) {
    // Mirrors worker-handler.ts: new per-document session and compileShared on
    // the first, completely new document. Does not reuse a document revision.
    const session = createCompilerV2CompileSession();
    result = session.compileShared(source, options, 'final');
    stats = session.stats;
    session.dispose();
  }
  const ms = performance.now() - start;
  if (profile) {
    const data = await profile.post('Profiler.stop');
    writeFileSync(profilePath, JSON.stringify(data.profile));
    profile.disconnect();
  }
  assert(result.ok, JSON.stringify(result.diagnostics.slice(0, 5)));
  assert.equal(stats.reusedBlocks, 0, 'The sample must compile an unseen revision');
  assert.equal(stats.compiledCharacters, source.length, 'The sample must process the entire fixture');
  return { ms, hash: fingerprint(result), chars: source.length, stats, components: result.document.usedComponents };
}
if (arg('fixture-out')) {
  assert.equal(picked.length, 1, 'Choose one fixture to write');
  writeFileSync(arg('fixture-out'), cases[picked[0]]());
} else if (arg('entry')) {
  const output = await sample(arg('entry'), picked[0], arg('profile'));
  console.log(JSON.stringify(output));
} else {
  const baseline = entry(arg('baseline-dist') ?? 'dist-library');
  const candidate = arg('candidate-dist') && entry(arg('candidate-dist'));
  const prior = arg('prior-dist') && entry(arg('prior-dist'));
  const count = Number(arg('samples') ?? 21);
  assert(Number.isInteger(count) && count > 0);
  const output = picked.map(name => {
    const engines = {};
    for (let i = 0; i < count; i++) {
      const builds = [['baseline', baseline], ...(prior ? [['prior', prior]] : []),
        ...(candidate ? [['candidate', candidate]] : [])];
      // Rotate start positions, then reverse direction; three-way reports
      // should not always place the intermediate build in the middle.
      const offset = i % builds.length;
      const order = [...builds.slice(offset), ...builds.slice(0, offset)];
      if (Math.floor(i / builds.length) % 2) order.reverse();
      for (const [label, module] of order) {
        const p = spawnSync(process.execPath, [self, '--entry=' + module, '--cases=' + name], {
          encoding: 'utf8', timeout: 60_000,
        });
        if (p.error) throw p.error;
        assert.equal(p.status, 0, label + ' / ' + name + ': ' + p.stderr);
        (engines[label] ??= []).push(JSON.parse(p.stdout));
      }
    }
    assert.equal(new Set(Object.values(engines).flat().map(result => result.hash)).size, 1, 'Compiled output differs: ' + name);
    const timing = Object.fromEntries(Object.entries(engines).map(([label, results]) => {
      const ms = results.map(x => x.ms).sort((a, b) => a - b);
      return [label, { samples: ms, p50: ms[Math.ceil(count * .5) - 1], p95: ms[Math.ceil(count * .95) - 1] }];
    }));
    const { hash, chars, components } = engines.baseline[0];
    const stats = Object.fromEntries(Object.entries(engines).map(([label, results]) => [label, results[0].stats]));
    return { name, hash, chars, components, stats, timing };
  });
  if (arg('output')) writeFileSync(arg('output'), JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify(output, null, 2));
}


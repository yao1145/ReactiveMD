import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { identify } from './compiler-soak-package.mjs';

// Run from the engine root after build:lib or set RMD_V3_CONSUMER to an
// independent consumer that has installed the candidate tarball. Sequential
// isolates keep the memory traces distinct; no network or publish step.
const output = resolve(process.argv[2] ?? 'artifacts/compiler-soak');
const tasks = {
  lifecycle: ['retirement'],
  churn: ['cache-pressure'],
  distinct: ['soak', '10000'],
  repeat: ['soak', '10000'],
  browser: ['soak-browser', '10000'],
  shift: ['soak', '10000'],
  long: ['long-window', '10000'],
};
const selected = process.argv.length > 3 ? process.argv.slice(3)
  : ['lifecycle', 'churn', 'distinct', 'repeat', 'browser'];
const target = identify();
const summary = { ...target, started: new Date().toISOString(), tests: {} };
mkdirSync(output, { recursive: true });
const save = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
try {
  for (const name of selected) {
    assert.ok(Object.hasOwn(tasks, name), 'Unknown stability task: ' + name);
    const [task, ...args] = tasks[name];
    const file = join(output, name + '.json');
    const command = ['--expose-gc', 'scripts/verify-compiler-' + task + '.mjs', ...args, file];
    if (task === 'soak') command.push(name);
    console.log('Starting', name);
    execFileSync(process.execPath, command, { stdio: 'inherit' });
    const result = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(identify(), target, 'Package changed during validation');
    for (const [field, value] of Object.entries(target)) assert.equal(result[field], value, name + ': ' + field);
    assert.equal(result.status, 'passed');
    summary.tests[name] = { finished: result.finished, counts: result.counts,
      edits: result.edits, comparisons: result.comparisons, postWarmup: result.postWarmup };
    save();
  }
  summary.status = 'passed';
} finally {
  summary.status ??= 'failed';
  summary.finished = new Date().toISOString();
  save();
}

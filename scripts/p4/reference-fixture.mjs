import assert from 'node:assert/strict';

const definition = '[source]: https://example.com "Source"';
export function referenceFixture() {
  const groups = Array.from({ length: 26 }, (_, i) => [
    '## Experiment ' + i,
    'A **local** document combines observations and reusable interactive controls. '.repeat(5),
    '<slider bind="gain' + i + '" label="Gain" initial="2" min="0" max="100">',
    'Signal {{ gain' + i + ' * 5 }}.',
    'A [cross reference][source] remains valid when defined after the whole document.',
  ].join('\n\n'));
  return [...groups, definition].join('\n\n');
}

export function referenceRevisions(source) {
  assert.ok(source.includes(definition), 'Expected the [source] definition in the mixed fixture');
  const url = '[source]: https://alternate.com "Changed"';
  const duplicate = '[Source]: https://second.org "Other"';
  const cases = [
    ['open', definition], ['url', url], ['invalid', url + '-new'], ['repair', url],
    ['duplicate-add', url + '\n\n' + duplicate],
    ['winner-invalid', url + '-new\n\n' + duplicate],
    ['winner-repair', url + '\n\n' + duplicate],
    ['swap', duplicate + '\n\n' + url],
    ['rename-second', duplicate + '\n\n' + url.replace('[source]', '[other]')],
    ['remove-second', url], ['rename-label', url.replace('[source]', '[renamed]')],
    ['repair-label', definition],
    ['append', definition + '\n\n## Extra\n\nFirst\n\nSecond\n\nThird'],
    ['reorder', definition + '\n\n## Extra\n\nSecond\n\nFirst\n\nThird'],
    ['delete', definition + '\n\n## Extra\n\nFirst\n\nThird'],
  ];
  const rows = cases.map(([kind, line]) => ({ kind, source: source.replace(definition, line) }));
  rows.push({ kind: 'cached', source: rows.at(-1).source });
  return rows;
}

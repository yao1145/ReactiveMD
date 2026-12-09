export const source = [
  '# V2 hydration',
  '',
  '<badge tone="success">Server-ready badge</badge>',
  '',
  '<input bind="reader" label="Reader name" initial="Alice">',
  '',
  '<select bind="choice" label="Preferred color">',
  '<option value="blue">Blue option</option>',
  '<option value="red">Red option</option>',
  '</select>',
  '',
  '<table label="Audit table">',
  '| Item | Count |',
  '| --- | ---: |',
  '| Server row | 2 |',
  '</table>',
  '',
  'Current reader: {{ reader }}',
].join('\n');

export const props = { source, staticFirst: true, colorScheme: 'light' };

// Same public manifest for the JS, Wasm, and incremental Worker replays.
// Offsets are UTF-16 code units; deliberately keep both CRLFs and a surrogate pair.
export const discountTag = '<discount-selector bind="rate" label="Rate" state-key="quote" initial="15">';
export const discountSource = [
  '<number bind="price" label="Price" initial="200">',
  discountTag,
  '<computed name="total" value="{{ price * (1 - rate / 100) }}">',
  'Total: {{ total }}',
].join('\n\n');

const full = [
  '# 价格估算 🧾', '',
  '<panel title="方案">',
  '<card title="报价">',
  discountTag,
  '</card>',
  '</panel>', '',
  '折后价：{{ 200 * (1 - rate / 100) }}',
].join('\r\n');

export const nestedSelectorTrace = [
  ['complete', full],
  ['open', full.replace('</panel>', '</panel')],
  ['repair', full],
  ['rename', full.replace('state-key="quote"', 'state-key="other"')],
  ['undo', full],
];

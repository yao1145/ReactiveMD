// All four hosts compile the same source. The editor keeps its own draft.
export const source = [
  '<number bind="price" label="Price" initial="200">',
  '<slider bind="rate" label="Rate" min="0" max="100" step="1" initial="15">',
  '<computed name="total" value="{{ price * (1 - rate / 100) }}">',
  '',
  '报价 🧾 {{ price * (1 - rate / 100) }} / {{ total }}',
].join('\r\n');

export const options = {};

import { createReactHost } from 'reactive-md/react';
import preset from 'reactive-md-discount-selector/react';
import { discountSource, discountTag, nestedSelectorTrace } from './trace.mjs';

export const host = createReactHost({ presets: ['default', preset] });
export const options = { config: host.config, strict: true };
const second = discountTag.replace('bind="rate"', 'bind="other"').replace('state-key="quote"', 'state-key="second"');
export const edits = {
  single: discountSource,
  prefix: '前缀 🧾\n\n' + discountSource,
  pair: discountSource + '\n\n' + second,
  reorder: second + '\n\n' + discountSource,
  duplicate: discountSource + '\n\n' + second.replace('state-key="second"', 'state-key="quote"'),
  removed: '报价已删除',
};
export const sequence = [
  ...Object.entries(edits),
  ['undoDelete', edits.single],
  ...nestedSelectorTrace,
];

import { defineLocalPreset, type LocalComponentDefinition } from 'reactive-md/sdk';
import { definition } from './definition.js';

// Keep the public declaration usable by hosts with the original v1 manifest type.
export const discountSelector: LocalComponentDefinition = definition;
export const preset = defineLocalPreset({
  protocol: 'reactive-md-preset/v1',
  id: 'example/discount-selector',
  version: '0.1.0',
  components: [discountSelector],
});
export default preset;

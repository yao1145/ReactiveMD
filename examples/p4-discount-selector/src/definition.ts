import {
  defineLocalComponent,
  type LocalComponentDefinition,
} from 'reactive-md/sdk';

// This entry must stay JSON-serializable after assembly. No React, callbacks,
// browser APIs, or host services in compiler/Worker messages.
export const discountProps = {
  label: { kind: 'string', default: 'Discount' },
  'state-key': { kind: 'string', static: true, required: true, pattern: '^[A-Za-z0-9_-]+$' },
} as const satisfies LocalComponentDefinition['props'];

export const definition = defineLocalComponent<typeof discountProps>({
  id: 'example/discount-selector',
  name: 'discount-selector',
  version: '0.1.0',
  protocol: 'reactive-md-component/v1',
  form: 'leaf',
  props: discountProps,
  bindings: {
    value: {
      bind: 'bind', initial: 'initial', initialRule: 'nearest-zero', required: true,
      kind: 'number', family: 'number',
      constraints: { min: { literal: 0 }, max: { literal: 100 }, step: { literal: 1 } },
    },
  },
  structure: { rule: 'none' },
  capabilities: { interactive: true, static: true, ssr: true, offline: true },
  authoring: {
    title: { en: 'Discount selector', zh: '折扣选择器' },
    description: {
      en: 'Pick a discount and compare it with the previous quote.',
      zh: '选择折扣，并与上次报价比较。',
    },
    category: 'input',
    insertText: '<discount-selector bind="rate" label="Rate" state-key="quote" initial="15">',
  },
});

import { negotiateLocalDocumentExpressions } from 'reactive-md/sdk';

export const source = [
  '<number bind="price" label="Price" initial="200">',
  '<slider bind="rate" label="Rate" min="0" max="100" step="1" initial="15">',
  '<computed name="total" value="{{ discount(price, rate) }}">',
  '',
  '报价 🧾 {{ discount(price, rate) }} / {{ total }}',
].join('\r\n');

export const offer = {
  target: 'document', protocols: ['reactive-md-document-expressions/v2'], sdkRange: '^0.7.0',
  functions: [{
    name: 'discount', version: '1.0.0',
    parameters: [{ name: 'price', kind: 'number' }, { name: 'rate', kind: 'number' }],
    dependencies: [], result: 'number', body: 'price * (1 - rate / 100)',
  }],
};
export const options = { documentExpressionsV2: negotiateLocalDocumentExpressions(offer) };

# Discount selector

[简体中文](README-ch.md)

Use the two compatible local tarballs in a React 19 project. The example is private; it has no registry installation.

```sh
npm install --strict-peer-deps react@19 react-dom@19 ./reactive-md-0.11.0.tgz ./reactive-md-discount-selector-0.1.0.tgz
```

```tsx
import { createReactHost, LocalReactiveDocument } from 'reactive-md/react';
import discountPreset from 'reactive-md-discount-selector/react';
import 'reactive-md/styles.css';

const host = createReactHost({ presets: ['default', discountPreset] });
const source = [
  '<number bind="price" label="Price" initial="200">',
  '<discount-selector bind="rate" label="Rate" state-key="quote" initial="15">',
  '<computed name="total" value="{{ price * (1 - rate / 100) }}">',
  'Total: {{ total }}',
].join('\n\n');

export function Quote() {
  return <LocalReactiveDocument source={source} reactConfig={host.reactConfig}
    stableComponentKeys />;
}
```

Select **20%** to change 170 to 160, then **Compare · 15%** to return to 170. The numeric binding owns the current rate. Only the previous rate and the change count live in the versioned sidecar. Use one stable, distinct `state-key` per selector and a distinct `documentId` per document.

The pure preset (default export) and `discountSelector` are safe to send to a Worker through the assembled config. Only the host imports `/react`. Use the same preset in SSR, client and offline builds. Static rendering shows the current percentage; interactive export requires a host bundle with this preset. A stock bundle cannot execute custom renderers.

Build the TypeScript source against the P4 candidate, starting from `reactive-md init preset`: install the engine tarball and React peers in this folder, then run `npm run check` and `npm pack`. The P4 hook upgrades a whole percentage from schema 1 to schema 2 on load and writes only on save. The original 0.11.0 host can render the packed example but skips old schemas and has no lifecycle observer. Unsupported or corrupt state falls back to a fresh comparison history.

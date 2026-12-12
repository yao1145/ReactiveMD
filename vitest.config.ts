import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';
import { packVisualStyles } from './scripts/pack-visual-styles';

export default defineConfig({
  define: { __RMD_V3_WASM__: JSON.stringify(readFileSync(new URL('./compiler-v3/prebuilt.wasm', import.meta.url)).toString('base64')) },
  plugins: [packVisualStyles()], test: { include: ['tests/**/*.test.{ts,tsx}'], testTimeout: 30_000 } });

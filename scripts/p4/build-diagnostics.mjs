// In a disposable checkout only: outputs are timing probes, NOT releasable
// packages. npm run build:lib (or ordinary npm pack) restores normal outputs.
import { execFileSync } from 'node:child_process';
import { build } from 'vite';
import { diagnosticPlugin } from './diagnostic-plugin.mjs';

const node = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' });
node('scripts/verify-compiler-v3-artifact.mjs');
await build({ configFile: 'vite.lib.config.ts', plugins: [diagnosticPlugin()] });
for (const configFile of ['vite.minimal.config.ts', 'vite.build.config.ts', 'vite.standalone.config.ts']) {
  await build({ configFile });
}
node('node_modules/typescript/bin/tsc', '-p', 'tsconfig.lib.json');
node('scripts/finalize-declarations.mjs');
console.log('Diagnostic build: private, local measurements only. Rebuild without probes for scored runs.');

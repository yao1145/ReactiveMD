import { startExternalCompilerV3Worker } from 'reactive-md/compiler/v3-external';
import wasmUrl from 'reactive-md/compiler/v3.wasm?url';

// Vite resolves both assets under the public base, including nested deployments.
startExternalCompilerV3Worker(wasmUrl);

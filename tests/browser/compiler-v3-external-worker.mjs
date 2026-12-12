import { startExternalCompilerV3Worker } from 'reactive-md/compiler/v3-external';
import wasmUrl from 'reactive-md/compiler/v3.wasm?url';

const location = new URL(self.location.href);
const asset = new URL(wasmUrl, location);
if (location.pathname.startsWith('/cdn/')) asset.port = __TEST_CDN_PORT__;
if (location.pathname.startsWith('/wrong-mime/')) asset.search = '?mime';
if (location.pathname.startsWith('/corrupt/')) asset.search = '?corrupt';
if (location.pathname.startsWith('/missing/')) asset.search = '?missing';
if (location.pathname.startsWith('/race/')) asset.search = '?delay';
startExternalCompilerV3Worker(asset);

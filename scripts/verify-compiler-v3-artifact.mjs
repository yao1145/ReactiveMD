import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const crate = new URL('../compiler-v3/', import.meta.url);
const sources = readdirSync(new URL('src/', crate), { recursive: true })
  .filter(name => name.endsWith('.rs')).map(name => 'src/' + name.replaceAll('\\', '/')).sort();
const digest = createHash('sha256');
for (const file of ['Cargo.toml', 'Cargo.lock', ...sources]) {
  digest.update(file + '\0').update(readFileSync(new URL(file, crate), 'utf8').replaceAll('\r\n', '\n')).update('\0');
}
const binary = readFileSync(new URL('prebuilt.wasm', crate));
const module = new WebAssembly.Module(binary);
const api = new WebAssembly.Instance(module).exports;
const manifest = { abi: api.abi_version(), recordBytes: api.record_size(),
  sourceSha256: digest.digest('hex'), wasmSha256: createHash('sha256').update(binary).digest('hex') };
const file = new URL('prebuilt.json', crate);
if (process.argv.includes('--update-prebuilt')) {
  const output = new URL('target/wasm32-unknown-unknown/release/reactive_md_compiler_v3.wasm', crate);
  assert.deepEqual(binary, readFileSync(output), 'Rebuild before updating the V3 manifest');
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}
assert.deepEqual(manifest, JSON.parse(readFileSync(file, 'utf8')),
  'Stale compiler-v3/prebuilt.wasm: run npm run update:compiler-v3 with the Wasm Rust target');
console.log('Verified packaged V3 Wasm, ABI', manifest.abi, manifest.wasmSha256);

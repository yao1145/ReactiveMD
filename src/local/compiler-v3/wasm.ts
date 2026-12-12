import { MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';

export const RECORD_WORDS = 7;
const MAX_RECORDS = 20_001;

// Node can transcode a JS string straight into the Wasm input view.
// Do not import a Node shim into the browser build or UTF-8-normalize lone
// surrogates: source offsets are measured in UTF-16 code units.
type NativeBuffer = {
  from(memory: ArrayBuffer, offset: number, length: number): {
    write(text: string, encoding: 'utf16le'): number;
  };
};
const host = globalThis as typeof globalThis & { Buffer?: NativeBuffer; process?: { versions?: { node?: string } } };
const nativeBuffer = host.process?.versions?.node ? host.Buffer : undefined;

interface ParserExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  prepare_forms(): number;
  plan_components(): number;
  component_ops(): number;
  abi_version(): number;
  record_size(): number;
  prepare_source(length: number): number;
  parse_document(): number;
  records(): number;
  index_source(): number;
  lexical_index(): number;
}

export type Fallback = 'context' | 'fence' | 'capacity' | 'projection';

/** Instantiate the trusted binary built alongside this adapter once per session. */
export class WasmParser {
  private readonly api: ParserExports;
  private loaded?: string;

  constructor(module: WebAssembly.Module) {
    const api = new WebAssembly.Instance(module).exports as ParserExports;
    if (!(api.memory instanceof WebAssembly.Memory) || api.abi_version?.() !== 6
      || api.record_size?.() !== RECORD_WORDS * Uint32Array.BYTES_PER_ELEMENT
      || typeof api.prepare_source !== 'function' || typeof api.parse_document !== 'function'
      || typeof api.records !== 'function' || typeof api.index_source !== 'function'
      || typeof api.prepare_forms !== 'function' || typeof api.plan_components !== 'function'
      || typeof api.component_ops !== 'function' || typeof api.lexical_index !== 'function') {
      throw new Error('Incompatible ReactiveMD compiler V3 module');
    }
    this.api = api;
  }

  private load(source: string): void {
    if (this.loaded === source) return;
    const api = this.api;
    const address = api.prepare_source(source.length);
    if (!address) throw new Error('V3 input allocation failed');
    if (nativeBuffer && source.length >= 1024) {
      const bytes = source.length * 2;
      const view = nativeBuffer.from(api.memory.buffer, address, bytes);
      if (view.write(source, 'utf16le') !== bytes) throw new Error('Incomplete V3 source transfer');
    } else {
      const input = new Uint16Array(api.memory.buffer, address, source.length);
      for (let i = 0; i < source.length; i++) input[i] = source.charCodeAt(i);
    }
    this.loaded = source;
  }

  index(source: string) {
    this.load(source);
    const count = this.api.index_source();
    if (count < 0 || count > source.length) throw new Error('Invalid V3 lexical index');
    const start = this.api.lexical_index();
    const words = new Uint32Array(this.api.memory.buffer, start, count);
    const lineStarts = [0];
    const delimiters = new Uint32Array(count);
    let size = 0;
    let previous = -1;
    for (const word of words) {
      const at = word & 0x7fffffff;
      if (at <= previous || at >= source.length) throw new Error('Invalid V3 source offset');
      if (word >>> 31) lineStarts.push(at + 1);
      else delimiters[size++] = at;
      previous = at;
    }
    return { lineStarts, delimiters: delimiters.subarray(0, size) };
  }

  plan(records: Uint32Array, fill: (forms: Uint8Array, data: Uint32Array) => boolean) {
    const { api } = this;
    const length = records.length;
    const start = api.prepare_forms();
    const forms = new Uint8Array(api.memory.buffer, start, length / RECORD_WORDS);
    const data = () => new Uint32Array(api.memory.buffer, api.records(), length);
    const count = fill(forms, data()) ? api.plan_components() : 0;
    if (count < 0 || count > 16_384) throw new Error('Invalid compiler V3 component plan');
    return { records: data(), ops: count ? new Uint32Array(api.memory.buffer, api.component_ops(), count * RECORD_WORDS) : undefined };
  }

  clear(): void {
    this.loaded = undefined;
  }

  /** Borrowed until the next parse. Materialize the tree before returning to the caller. */
  parse(source: string): Uint32Array | Fallback {
    if (source.length > MAX_LOCAL_DOCUMENT_LENGTH) return 'capacity';
    this.load(source);
    const api = this.api;
    const count = api.parse_document();
    if (count === -1) return 'context';
    if (count === -2) return 'fence';
    if (count === -3) return 'capacity';
    if (count < 0 || count > MAX_RECORDS) throw new Error('Invalid V3 record count');
    // Growing the output arena can detach the input buffer.
    const start = api.records();
    return new Uint32Array(api.memory.buffer, start, count * RECORD_WORDS);
  }
}

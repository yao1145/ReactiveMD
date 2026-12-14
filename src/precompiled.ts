import { declaresExpressions } from './sdk/document-expressions';
import { sha256Utf16 } from './contracts/sha256-utf16';
import { localComponentConfigKey } from './assemblies/default-config';
import { getLocalComponentRegistry } from './assemblies/default-registry';
import { readLocalCompileOptions } from './assemblies/default-options';
import { validateLocalComponentContracts } from './export/requirements';
import { compatibleDocumentExpressions } from './export/document-expressions';
import { LOCAL_ENGINE_VERSION } from './sdk/version';
import { LOCAL_SYNTAX_VERSION, type LocalCompileOptions, type LocalCompileResult } from './local/types';
import { localWorkerOptionsKey } from './compiler/transport/worker-job';

/** Persist only published IR, never a parser arena, runtime state or a session. */
export const LOCAL_PRECOMPILED_FORMAT = 'reactive-md-ir/v1' as const;
type Success = Extract<LocalCompileResult, { ok: true }>;
type Miss = 'version' | 'source' | 'registry' | 'options' | 'corrupt';
export type LocalPrecompiledRead = { ok: true; result: Success } | { ok: false; reason: Miss };
const MAX_CHARS = 32 * 1024 * 1024;
const sentinel = '\0rmd';

// JSON drops present-but-undefined fields and normalizes -0. Keep both without
// reserving any *values* in author text. Never assign "__proto__" to an object.
function encode(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && Object.hasOwn(value, sentinel)) throw new TypeError('Reserved IR property');
  if (value === undefined) return { [sentinel]: 'undefined' };
  if (Object.is(value, -0)) return { [sentinel]: '-0' };
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('Invalid IR number');
  return value;
}

function decode(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const child = record[key];
      if (!child || typeof child !== 'object' || !Object.hasOwn(child, sentinel)) continue;
      const tag = (child as Record<string, unknown>)[sentinel];
      if (Object.keys(child).length !== 1 || (tag !== 'undefined' && tag !== '-0')) throw new Error('Invalid IR tag');
      record[key] = tag === '-0' ? -0 : undefined;
    }
  }
  return value;
}

async function hash(input: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

async function identity(source: string, options?: LocalCompileOptions) {
  if (options?.sourcePhase === 'streaming' || !readLocalCompileOptions(options).ok) {
    throw new TypeError('Expected valid final compilation options');
  }
  // Quoting first preserves isolated UTF-16 surrogates through UTF-8 encoding.
  const [sourceDigest, optionsDigest, registryDigest] = await Promise.all([
    hash(JSON.stringify(source)), hash(JSON.stringify([localWorkerOptionsKey(options), options?.sourcePhase])),
    hash(JSON.stringify(localComponentConfigKey(options?.config))),
  ]);
  return { sourceDigest, optionsDigest, registryDigest };
}

function compatible(result: Success, options?: LocalCompileOptions): boolean {
  const doc = result.document;
  const parsed = readLocalCompileOptions(options);
  // compileLocal keeps its legacy status-less shape, even for explicit final.
  // A phase-aware session can additionally report a valid or recovered result.
  if (!parsed.ok || parsed.sourcePhase === 'streaming') return false;
  if (result.status !== undefined && (parsed.sourcePhase !== 'final'
    || (result.status !== 'valid' && result.status !== 'recovered'))) return false;
  const policy = doc.capabilities?.policy ?? doc.html;
  if (policy && (policy.enableJavaScript !== parsed.html.enableJavaScript
    || policy.enableExtendedHtml !== parsed.html.enableExtendedHtml || policy.enableCss !== parsed.html.enableCss)) return false;
  if (doc.syntax !== 'local' || doc.syntaxVersion !== LOCAL_SYNTAX_VERSION
    || !Array.isArray(doc.nodes) || !doc.bindings || !doc.initialState || !Array.isArray(result.diagnostics)
    || (doc.componentConfigKey !== undefined && doc.componentConfigKey !== localComponentConfigKey(options?.config))) return false;
  const installed = getLocalComponentRegistry(options?.config);
  return compatibleDocumentExpressions(doc, parsed.documentExpressions, installed) && validateLocalComponentContracts({
    document: doc, installed,
    externalNames: new Set(options?.config?.components.map(item => item.name)),
  }).length === 0;
}

/** Write the successful final result with the exact options used to produce it. */
export async function serializeLocalPrecompiled(result: Success, options?: LocalCompileOptions): Promise<string> {
  if (!result.ok || !compatible(result, options)) {
    if ((options && declaresExpressions(options)) || (result.ok && (result.document.documentExpressions || result.document.documentExpressionsV2))) {
      throw new TypeError('Document expressions require matching final IR, dependencies and declaration options.');
    }
    throw new TypeError('Expected compatible final IR');
  }
  const payload = JSON.stringify(result, encode);
  const header = {
    format: LOCAL_PRECOMPILED_FORMAT, engine: LOCAL_ENGINE_VERSION, syntax: LOCAL_SYNTAX_VERSION,
    ...await identity(result.document.source, options), checksum: await hash(payload),
  };
  const file = JSON.stringify(header) + '\n' + payload;
  if (file.length > MAX_CHARS) throw new RangeError('Precompiled document exceeds size limit');
  return file;
}

/**
 * Read a trusted build artifact only. Checksums detect corruption; they do not
 * authenticate a publisher. On any miss compile the original source instead.
 */
export async function readLocalPrecompiled(file: string, source: string, options?: LocalCompileOptions): Promise<LocalPrecompiledRead> {
  try {
    if (options && declaresExpressions(options) && !readLocalCompileOptions(options).ok) {
      return { ok: false, reason: 'options' };
    }
    const split = file.indexOf('\n');
    if (file.length > MAX_CHARS || split <= 0 || split > 2048) return { ok: false, reason: 'corrupt' };
    const header = JSON.parse(file.slice(0, split));
    if (header.format !== LOCAL_PRECOMPILED_FORMAT || header.engine !== LOCAL_ENGINE_VERSION
      || header.syntax !== LOCAL_SYNTAX_VERSION) return { ok: false, reason: 'version' };
    const ids = await identity(source, options);
    if (header.sourceDigest !== ids.sourceDigest) return { ok: false, reason: 'source' };
    if (header.registryDigest !== ids.registryDigest) return { ok: false, reason: 'registry' };
    if (header.optionsDigest !== ids.optionsDigest) return { ok: false, reason: 'options' };
    const payload = file.slice(split + 1);
    if (await hash(payload) !== header.checksum) return { ok: false, reason: 'corrupt' };
    const result = JSON.parse(payload, decode) as Success;
    if (result.ok !== true || result.document.source !== source || !compatible(result, options)) {
      return { ok: false, reason: 'corrupt' };
    }
    return { ok: true, result };
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
}

/**
 * An offline HTML file has a synchronous mount contract (including file://,
 * without SubtleCrypto). Reuse the .rmdc lossless codec and compatibility
 * checks, but seal the complete envelope with ONE pin in the trusted IIFE.
 * JSON, DOM attributes and editable checksums never confer trust.
 */
export const OFFLINE_IR_PIN = '__RMD_OFFLINE_IR_SHA256_V1_4AEFE7316D__';

function offlineKey(options?: LocalCompileOptions): string {
  return JSON.stringify([
    LOCAL_PRECOMPILED_FORMAT, LOCAL_ENGINE_VERSION, LOCAL_SYNTAX_VERSION,
    localWorkerOptionsKey(options), options?.sourcePhase, localComponentConfigKey(options?.config),
  ]);
}

/** For the trusted HTML builder only. A codec miss must not prevent export. */
export function sealOfflineIr(result: LocalCompileResult, source: string, options?: LocalCompileOptions) {
  try {
    if (!result.ok || result.document.source !== source || !compatible(result, options)) return;
    const file = JSON.stringify([offlineKey(options), result], encode);
    if (file.length <= MAX_CHARS) return { file, pin: sha256Utf16(file) };
  } catch {
    // Non-portable data (e.g. an unsupported value) keeps the source path.
  }
}

/** The exporter substitutes the pin in executable code, never in the payload. */
export function readOfflineIr(file: string | undefined, source: string, options?: LocalCompileOptions): Success | undefined {
  try {
    if (typeof file !== 'string' || file.length > MAX_CHARS || sha256Utf16(file) !== OFFLINE_IR_PIN) return;
    const [key, result] = JSON.parse(file, decode) as [string, Success];
    if (key === offlineKey(options) && result.ok === true && result.document.source === source
      && compatible(result, options)) return result;
  } catch {
    // Do not allow a missing/corrupt/incompatible sidecar to break hydration.
  }
}

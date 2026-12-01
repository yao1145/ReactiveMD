import { MAX_LOCAL_DIAGNOSTICS, MAX_LOCAL_DIAGNOSTIC_LENGTH } from '../../contracts/limits';
import { createLocalRuntime, restoreLocalRuntimeValues } from './runtime';
import { LOCAL_SYNTAX_VERSION } from '../types';
import { localCodeUnitPrefix } from '../source/source-context';
import { localSourceDigest } from '../../runtime-services/identity';
import { sha256Utf16 } from '../../contracts/sha256-utf16';
import { MACRO_SYMBOL_PREFIX } from '../evaluation/expression/internal-names';
import type {
  Diagnostic,
  LocalDocument,
  LocalRuntime,
  LocalValue,
} from '../types';

export { localSourceDigest };

/** Version tag for the portable, shareable parameter state format. */
export const LOCAL_STATE_FORMAT = 'reactive-md-state/v1' as const;
export const LOCAL_MACRO_STATE_FORMAT = 'reactive-md-macro-state/v1' as const;

/** Default payload budget: one mebibyte of JSON text. */
const DEFAULT_MAX_STATE_LENGTH = 1024 * 1024;

/** FNV-1a is an integrity check, not a security signature. */
const DIGEST_PATTERN = /^fnv1a32:[0-9a-f]{8}$/;
const MACRO_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

const TOP_LEVEL_KEYS = new Set(['format', 'syntax', 'sourceDigest', 'parameters', 'generator']);
const GENERATOR_KEYS = new Set(['name', 'version']);

const textEncoder = new TextEncoder();

export interface LocalStateGenerator {
  name: string;
  version: string;
}

export interface LocalStateFile {
  format: typeof LOCAL_STATE_FORMAT;
  /** Syntax revision the state was produced for (currently `local-draft-4`). */
  syntax: string;
  /** Deterministic digest of the document source. */
  sourceDigest: string;
  /** Public binding name -> serializable value. */
  parameters: Record<string, LocalValue>;
  generator?: LocalStateGenerator;
}

export interface LocalMacroStateFile {
  readonly format: typeof LOCAL_MACRO_STATE_FORMAT;
  readonly sourceDigest: string;
  readonly configKey: string;
  readonly state: Readonly<Record<string, LocalValue>>;
}

export type LocalMacroStateParseResult =
  | { ok: true; file: LocalMacroStateFile }
  | { ok: false; diagnostics: Diagnostic[] };

export type LocalStateParseResult =
  | { ok: true; file: LocalStateFile }
  | { ok: false; diagnostics: Diagnostic[] };

export type LocalStateResolution =
  | { ok: true; file: LocalStateFile; state: Readonly<Record<string, LocalValue>> }
  | { ok: false; diagnostics: Diagnostic[] };

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function diagnostic(code: string, message: string): Diagnostic {
  const text = message.length > MAX_LOCAL_DIAGNOSTIC_LENGTH
    ? `${localCodeUnitPrefix(message, MAX_LOCAL_DIAGNOSTIC_LENGTH - 1)}…`
    : message;
  return {
    code,
    message: text,
    severity: 'error',
    range: { start: 0, end: 0 },
    ...(code.startsWith('local.state.macro.') ? { messageKey: code } : {}),
    line: 1,
    column: 1,
  };
}

function pushDiagnostic(list: Diagnostic[], code: string, message: string): void {
  if (list.length < MAX_LOCAL_DIAGNOSTICS) list.push(diagnostic(code, message));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reject unpaired UTF-16 surrogates; JSON cannot represent them portably. */
function isWellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }
      return false;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

type NormalizedValue = { ok: true; value: LocalValue } | { ok: false; message: string };

/** Accept JSON-safe primitives and homogeneous string/finite-number arrays. */
function normalizeStateValue(value: unknown): NormalizedValue {
  if (typeof value === 'string') {
    if (!isWellFormedText(value)) return { ok: false, message: 'contains malformed Unicode.' };
    return { ok: true, value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { ok: false, message: 'must be a finite number.' };
    return { ok: true, value };
  }
  if (typeof value === 'boolean' || value === null) return { ok: true, value };
  if (Array.isArray(value)) {
    const clone: (string | number)[] = [];
    const kind = value.length === 0 ? 'string' : typeof value[0];
    for (let index = 0; index < value.length; index += 1) {
      const entry: unknown = value[index];
      if (kind === 'string' && typeof entry === 'string') {
        if (!isWellFormedText(entry)) return { ok: false, message: 'contains malformed Unicode.' };
        clone.push(entry);
      } else if (kind === 'number' && typeof entry === 'number' && Number.isFinite(entry)) clone.push(entry);
      else return { ok: false, message: 'must be an array of strings or finite numbers of one kind.' };
    }
    return { ok: true, value: Object.freeze(clone) as unknown as LocalValue };
  }
  return { ok: false, message: 'must be a string, finite number, boolean, null or homogeneous primitive array.' };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function freezeFile(file: LocalStateFile): LocalStateFile {
  Object.freeze(file.parameters);
  if (file.generator) Object.freeze(file.generator);
  return Object.freeze(file);
}

function normalizeGenerator(generator: LocalStateGenerator): LocalStateGenerator {
  if (!generator || typeof generator !== 'object' || Array.isArray(generator)) {
    throw new TypeError('generator must be an object with string name and version.');
  }
  if (typeof generator.name !== 'string' || typeof generator.version !== 'string') {
    throw new TypeError('generator must have string name and version.');
  }
  if (!isWellFormedText(generator.name) || !isWellFormedText(generator.version)) {
    throw new TypeError('generator name and version must be well-formed Unicode strings.');
  }
  return Object.freeze({ name: generator.name, version: generator.version });
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    const sample = value.length > 48 ? `${localCodeUnitPrefix(value, 48)}…` : value;
    return `"${sample}"`;
  }
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

/** Size in UTF-8 bytes, short-circuiting once the budget is exceeded. */
function payloadLength(text: string, maxLength: number): number {
  if (text.length > maxLength) return text.length;
  return textEncoder.encode(text).byteLength;
}

/** Measure an already parsed payload by serializing it as JSON. */
function measureSerialized(value: unknown, maxLength: number): number | null {
  let text: string;
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') return null;
    text = serialized;
  } catch {
    return null;
  }
  return payloadLength(text, maxLength);
}

function readMaxLength(options?: { maxLength?: number }): number {
  if (options === undefined) return DEFAULT_MAX_STATE_LENGTH;
  if (options === null || typeof options !== 'object') {
    throw new TypeError('parseLocalState options must be an object.');
  }
  const { maxLength } = options;
  if (maxLength === undefined) return DEFAULT_MAX_STATE_LENGTH;
  if (typeof maxLength !== 'number' || !Number.isSafeInteger(maxLength) || maxLength <= 0) {
    throw new RangeError('maxLength must be a finite positive integer.');
  }
  return maxLength;
}

/** Parse bounded plain data before comparing the sidecar to a compiled document. */
export function parseLocalMacroState(
  input: unknown,
  options?: { maxLength?: number },
): LocalMacroStateParseResult {
  const invalid = (message: string): LocalMacroStateParseResult => ({
    ok: false, diagnostics: [diagnostic('local.state.macro.invalid', message)],
  });
  try {
    const maxLength = readMaxLength(options);
    const length = typeof input === 'string' ? payloadLength(input, maxLength) : measureSerialized(input, maxLength);
    if (length === null || length > maxLength) return invalid('The macro state file exceeds the state size limit or is not JSON.');
    const value: unknown = typeof input === 'string' ? JSON.parse(input) : input;
    if (!isPlainRecord(value) || Object.keys(value).length !== 4 || value.format !== LOCAL_MACRO_STATE_FORMAT
      || typeof value.sourceDigest !== 'string' || !MACRO_DIGEST_PATTERN.test(value.sourceDigest)
      || typeof value.configKey !== 'string' || !MACRO_DIGEST_PATTERN.test(value.configKey) || !isPlainRecord(value.state)) {
      return invalid('Invalid macro state format, digest, configuration or binding record.');
    }
    const state: Record<string, LocalValue> = {};
    for (const key of Object.keys(value.state).sort()) {
      if (!key.startsWith(MACRO_SYMBOL_PREFIX)) return invalid('Macro state accepts only private macro bindings.');
      const normalized = normalizeStateValue(value.state[key]);
      if (!normalized.ok) return invalid('Invalid macro binding "' + key + '" ' + normalized.message);
      state[key] = normalized.value;
    }
    return { ok: true, file: Object.freeze({
      format: LOCAL_MACRO_STATE_FORMAT, sourceDigest: value.sourceDigest, configKey: value.configKey, state: Object.freeze(state),
    }) };
  } catch {
    return invalid('Cannot read the macro state file.');
  }
}

function macroBindingKeys(document: LocalDocument): string[] {
  return Object.keys(document.bindings).filter(key => key.startsWith(MACRO_SYMBOL_PREFIX));
}

export function createLocalMacroStateFile(
  document: LocalDocument,
  snapshot: Readonly<Record<string, LocalValue>>,
): LocalMacroStateFile {
  if (!document.macroConfigKey) throw new TypeError('Macro state requires a compiled macro document.');
  const state: Record<string, LocalValue> = {};
  for (const key of macroBindingKeys(document)) {
    if (!Object.hasOwn(snapshot, key)) throw new TypeError('Missing macro binding "' + key + '".');
    state[key] = snapshot[key];
  }
  const captured = parseLocalMacroState({
    format: LOCAL_MACRO_STATE_FORMAT,
    sourceDigest: sha256Utf16(document.source),
    configKey: document.macroConfigKey,
    state,
  });
  if (!captured.ok) throw new TypeError(captured.diagnostics[0].message);
  return captured.file;
}

export function captureLocalMacroState(runtime: LocalRuntime): LocalMacroStateFile {
  return createLocalMacroStateFile(runtime.document, runtime.snapshot().state);
}

/* ------------------------------------------------------------------ */
/* Creation                                                            */
/* ------------------------------------------------------------------ */

/**
 * Capture every public binding from a runtime state. Internal `@...` binding
 * keys and declared read-only values are ignored so a full snapshot can be passed in;
 * unknown keys, missing public keys and non-serializable values are rejected.
 */
export function createLocalStateFile(
  document: LocalDocument,
  state: Readonly<Record<string, LocalValue>>,
  generator?: LocalStateGenerator,
): LocalStateFile {
  if (!document || document.syntax !== 'local' || typeof document.source !== 'string') {
    throw new TypeError('createLocalStateFile requires a compiled local document.');
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new TypeError('createLocalStateFile requires a state object.');
  }

  const publicKeys = Object.keys(document.bindings)
    .filter((key) => !key.startsWith('@'))
    .sort();
  const publicSet = new Set(publicKeys);
  const captured = new Map<string, LocalValue>();

  for (const key of Object.keys(state)) {
    if (Object.hasOwn(document.computations ?? {}, key)) continue;
    if (key.startsWith('@')) {
      if (!Object.hasOwn(document.bindings, key)) {
        throw new Error(`Cannot persist parameter "${key}": it is not a binding of this document.`);
      }
      continue;
    }
    if (!publicSet.has(key)) {
      throw new Error(`Cannot persist parameter "${key}": it is not a public binding of this document.`);
    }
    const result = normalizeStateValue(state[key]);
    if (!result.ok) {
      throw new TypeError(`Cannot persist parameter "${key}": the value ${result.message}`);
    }
    captured.set(key, result.value);
  }

  const parameters: Record<string, LocalValue> = {};
  for (const key of publicKeys) {
    if (!captured.has(key)) {
      throw new Error(`Cannot persist the document: parameter "${key}" is missing from the supplied state.`);
    }
    parameters[key] = captured.get(key) as LocalValue;
  }

  const file: LocalStateFile = {
    format: LOCAL_STATE_FORMAT,
    syntax: LOCAL_SYNTAX_VERSION,
    sourceDigest: localSourceDigest(document.source),
    parameters,
  };
  if (generator !== undefined) file.generator = normalizeGenerator(generator);
  return freezeFile(file);
}

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

function parseLocalStateUnsafe(input: unknown, maxLength: number): LocalStateParseResult {
  const diagnostics: Diagnostic[] = [];
  const fail = (code: string, message: string): void => pushDiagnostic(diagnostics, code, message);

  let payload: unknown = input;
  if (typeof input === 'string') {
    if (payloadLength(input, maxLength) > maxLength) {
      return {
        ok: false,
        diagnostics: [diagnostic(
          'local.state.size',
          `The state payload exceeds the ${maxLength}-byte limit.`,
        )],
      };
    }
    if (!isWellFormedText(input)) {
      return { ok: false, diagnostics: [diagnostic('local.state.utf', 'The state payload contains malformed Unicode.')] };
    }
    try {
      payload = JSON.parse(input);
    } catch (error) {
      return {
        ok: false,
        diagnostics: [diagnostic('local.state.json', `The state payload is not valid JSON: ${errorText(error)}`)],
      };
    }
  } else {
    const length = measureSerialized(input, maxLength);
    if (length === null) {
      return { ok: false, diagnostics: [diagnostic('local.state.shape', 'The state payload must be a JSON object.')] };
    }
    if (length > maxLength) {
      return {
        ok: false,
        diagnostics: [diagnostic(
          'local.state.size',
          `The state payload exceeds the ${maxLength}-byte limit.`,
        )],
      };
    }
  }

  if (!isPlainRecord(payload)) {
    return { ok: false, diagnostics: [diagnostic('local.state.shape', 'The state payload must be a JSON object.')] };
  }
  if (Object.getOwnPropertySymbols(payload).length > 0) {
    fail('local.state.shape', 'The state payload cannot use symbol keys.');
  }

  for (const key of Object.keys(payload)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      fail('local.state.key', `Unknown top-level state key "${key}".`);
    }
  }

  const format = payload.format;
  if (format !== LOCAL_STATE_FORMAT) {
    fail('local.state.format', `Unsupported state format ${describeValue(format)}; expected "${LOCAL_STATE_FORMAT}".`);
  }

  const syntax = payload.syntax;
  if (syntax !== LOCAL_SYNTAX_VERSION) {
    fail('local.state.syntax', `Unsupported state syntax ${describeValue(syntax)}; expected "${LOCAL_SYNTAX_VERSION}".`);
  }

  const sourceDigest = payload.sourceDigest;
  if (typeof sourceDigest !== 'string' || !DIGEST_PATTERN.test(sourceDigest)) {
    fail('local.state.digest', 'sourceDigest must match "fnv1a32:" followed by 8 lowercase hexadecimal digits.');
  }

  const parameters: Record<string, LocalValue> = {};
  const rawParameters = payload.parameters;
  if (!isPlainRecord(rawParameters)) {
    fail('local.state.parameters', 'parameters must be a JSON object of public binding values.');
  } else {
    for (const key of Object.keys(rawParameters).sort()) {
      if (key === '__proto__') {
        fail('local.state.parameter.prototype', 'Parameter names cannot be "__proto__".');
        continue;
      }
      if (key.startsWith('@')) {
        fail('local.state.parameter.internal', `Internal parameter "${key}" cannot be persisted.`);
        continue;
      }
      const result = normalizeStateValue(rawParameters[key]);
      if (!result.ok) {
        fail('local.state.parameter.value', `Parameter "${key}" ${result.message}`);
        continue;
      }
      parameters[key] = result.value;
    }
  }

  let generator: LocalStateGenerator | undefined;
  if (Object.hasOwn(payload, 'generator')) {
    const rawGenerator = payload.generator;
    if (!isPlainRecord(rawGenerator)) {
      fail('local.state.generator', 'generator must be an object with string name and version.');
    } else {
      for (const key of Object.keys(rawGenerator)) {
        if (!GENERATOR_KEYS.has(key)) {
          fail('local.state.generator', `generator has unknown key "${key}".`);
        }
      }
      if (typeof rawGenerator.name !== 'string' || typeof rawGenerator.version !== 'string') {
        fail('local.state.generator', 'generator must have string name and version.');
      } else if (!isWellFormedText(rawGenerator.name) || !isWellFormedText(rawGenerator.version)) {
        fail('local.state.utf', 'generator contains malformed Unicode.');
      } else {
        generator = Object.freeze({ name: rawGenerator.name, version: rawGenerator.version });
      }
    }
  }

  if (diagnostics.length) return { ok: false, diagnostics };

  const file: LocalStateFile = {
    format: LOCAL_STATE_FORMAT,
    syntax: LOCAL_SYNTAX_VERSION,
    sourceDigest: sourceDigest as string,
    parameters,
  };
  if (generator) file.generator = generator;
  return { ok: true, file: freezeFile(file) };
}

/**
 * Parse a serialized state file (or an already parsed value). Malformed input
 * never throws; it produces diagnostics under `local.state.*` at 1:1.
 */
export function parseLocalState(
  input: string | unknown,
  options?: { maxLength?: number },
): LocalStateParseResult {
  const maxLength = readMaxLength(options);
  try {
    return parseLocalStateUnsafe(input, maxLength);
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic('local.state.invalid', `Cannot read the local state: ${errorText(error)}`)],
    };
  }
}

/* ------------------------------------------------------------------ */
/* Resolution                                                          */
/* ------------------------------------------------------------------ */

function publicStateSnapshot(
  runtime: LocalRuntime,
  expectedKeys: string[],
): Readonly<Record<string, LocalValue>> {
  const snapshot = runtime.snapshot();
  const state: Record<string, LocalValue> = {};
  for (const key of expectedKeys) {
    const value = snapshot.state[key];
    state[key] = Array.isArray(value)
      ? (Object.freeze([...value]) as unknown as LocalValue)
      : value;
  }
  return Object.freeze(state);
}

export interface LocalStateResolutionOptions {
  maxLength?: number;
  externalValues?: Readonly<Record<string, LocalValue>>;
  macroState?: unknown;
}

function readStateValues(
  document: LocalDocument,
  input: unknown,
  options?: Pick<LocalStateResolutionOptions, 'maxLength' | 'macroState'>,
): LocalStateResolution {
  const parsed = parseLocalState(input, options);
  if (!parsed.ok) return parsed;

  if (
    !document
    || document.syntax !== 'local'
    || typeof document.source !== 'string'
    || !Array.isArray(document.nodes)
    || !document.bindings
  ) {
    return {
      ok: false,
      diagnostics: [diagnostic('local.state.document', 'resolveLocalState requires a compiled local document.')],
    };
  }

  if (parsed.file.sourceDigest !== localSourceDigest(document.source)) {
    return {
      ok: false,
      diagnostics: [diagnostic(
        'local.state.source',
        'This state file was created for a different document (source digest mismatch).',
      )],
    };
  }

  const expected = new Set(Object.keys(document.bindings).filter(key => !key.startsWith('@')));
  const diagnostics: Diagnostic[] = [];

  for (const key of Object.keys(parsed.file.parameters)) {
    if (!expected.has(key)) {
      pushDiagnostic(
        diagnostics,
        'local.state.parameter.unknown',
        `The state contains unknown parameter "${key}" for this document.`,
      );
    }
  }
  for (const key of expected) {
    if (!Object.hasOwn(parsed.file.parameters, key)) {
      pushDiagnostic(
        diagnostics,
        'local.state.parameter.missing',
        `The state is missing parameter "${key}".`,
      );
    }
  }
  if (diagnostics.length) return { ok: false, diagnostics };

  if (options?.macroState !== undefined) {
    const parsedMacro = parseLocalMacroState(options.macroState, options);
    if (!parsedMacro.ok) return parsedMacro;
    const macro = parsedMacro.file;
    if (macro.sourceDigest !== sha256Utf16(document.source)) {
      return { ok: false, diagnostics: [diagnostic('local.state.macro.source', 'The macro state belongs to a different source.')] };
    }
    if (macro.configKey !== document.macroConfigKey) {
      return { ok: false, diagnostics: [diagnostic('local.state.macro.config', 'The macro state belongs to a different compilation configuration.')] };
    }
    const keys = macroBindingKeys(document);
    if (keys.length !== Object.keys(macro.state).length || keys.some(key => !Object.hasOwn(macro.state, key))) {
      return { ok: false, diagnostics: [diagnostic('local.state.macro.bindings', 'The macro state does not match the private bindings of this document.')] };
    }
    return { ok: true, file: parsed.file, state: { ...parsed.file.parameters, ...macro.state } };
  }

  return { ok: true, file: parsed.file, state: parsed.file.parameters };
}

function resolveInternal(
  document: LocalDocument,
  input: unknown,
  options?: LocalStateResolutionOptions,
): LocalStateResolution {
  const requested = readStateValues(document, input, options);
  if (!requested.ok) return requested;

  let temporary: LocalRuntime;
  try {
    temporary = createLocalRuntime(document, { externalValues: options?.externalValues });
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic('local.state.document', `Cannot validate this document: ${errorText(error)}`)],
    };
  }

  try {
    const errors = restoreLocalRuntimeValues(temporary, requested.state);
    if (errors.length) return { ok: false, diagnostics: errors };
    return {
      ok: true,
      file: requested.file,
      state: publicStateSnapshot(temporary, Object.keys(requested.state).sort()),
    };
  } finally {
    temporary.dispose();
  }
}

/**
 * Verify a state file against a compiled document and normalize its values
 * through a throwaway runtime. No live runtime is created or mutated.
 */
export function resolveLocalState(
  document: LocalDocument,
  input: string | unknown,
  options?: LocalStateResolutionOptions,
): LocalStateResolution {
  try {
    return resolveInternal(document, input, options);
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic('local.state.invalid', `Cannot resolve the local state: ${errorText(error)}`)],
    };
  }
}

/* ------------------------------------------------------------------ */
/* Application                                                         */
/* ------------------------------------------------------------------ */

/** Validate and apply public parameters and optional macro values as one runtime transaction. */
export function applyLocalState(
  runtime: LocalRuntime,
  file: LocalStateFile,
  options?: Pick<LocalStateResolutionOptions, 'maxLength' | 'macroState'>,
): Diagnostic[] {
  try {
    const requested = readStateValues(runtime.document, file, options);
    return requested.ok ? restoreLocalRuntimeValues(runtime, requested.state) : requested.diagnostics;
  } catch (error) {
    return [diagnostic('local.state.invalid', `Cannot apply the local state: ${errorText(error)}`)];
  }
}

/* ------------------------------------------------------------------ */
/* Runtime integration                                                 */
/* ------------------------------------------------------------------ */

/**
 * Capture the live runtime's public parameters in the portable state format.
 * The runtime snapshot may contain internal bindings; the state file never does.
 */
export function exportLocalState(
  runtime: LocalRuntime,
  generator?: LocalStateGenerator,
): LocalStateFile {
  return createLocalStateFile(runtime.document, runtime.getParameters(), generator);
}

/**
 * Parse a serialized or already-parsed state payload and apply it to a live
 * runtime. Returns diagnostics and never throws for malformed input; a failed
 * import leaves the runtime state untouched.
 */
export function importLocalState(
  runtime: LocalRuntime,
  input: string | unknown,
  options?: Pick<LocalStateResolutionOptions, 'maxLength' | 'macroState'>,
): Diagnostic[] {
  const parsed = parseLocalState(input, options);
  if (!parsed.ok) return parsed.diagnostics;
  return applyLocalState(runtime, parsed.file, options);
}

/* ------------------------------------------------------------------ */
/* Serialization                                                       */
/* ------------------------------------------------------------------ */

/**
 * Produce stable JSON in a canonical key order. The CLI is responsible for
 * wrapping the result in an HTML/script context; no HTML escaping happens here.
 */
export function serializeLocalState(file: LocalStateFile): string {
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw new TypeError('serializeLocalState requires a state file.');
  }
  if (!file.parameters || typeof file.parameters !== 'object' || Array.isArray(file.parameters)) {
    throw new TypeError('serializeLocalState requires an object of parameters.');
  }

  const parameters: Record<string, LocalValue> = Object.create(null);
  for (const key of Object.keys(file.parameters).sort()) {
    if (key === '__proto__' || key.startsWith('@')) {
      throw new TypeError(`Cannot serialize parameter "${key}".`);
    }
    const result = normalizeStateValue(file.parameters[key]);
    if (!result.ok) {
      throw new TypeError(`Cannot serialize parameter "${key}": the value ${result.message}`);
    }
    parameters[key] = result.value;
  }

  const output: Record<string, unknown> = {
    format: file.format,
    syntax: file.syntax,
    sourceDigest: file.sourceDigest,
    parameters,
  };
  if (file.generator !== undefined) {
    const generator = normalizeGenerator(file.generator);
    output.generator = { name: generator.name, version: generator.version };
  }
  return JSON.stringify(output);
}

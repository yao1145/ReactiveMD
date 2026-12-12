import { parseLocalMacroState, type LocalStateFile } from '../local/runtime/state';
import { readLocalCompileOptions } from '../assemblies/default-options';
import { portableCompileOptions } from '../local/configuration/portable-options';
import { validateLocalExtensionRequirements } from '../export/requirements';
import { validateLocalRestorationRequirements } from '../export/restoration';
import { readLocalExportResources } from '../export/resources';
import type { Diagnostic, LocalCompileOptions } from '../local/types';
import type { ShareableMountPayload } from '../shareable';
import {
  parseLocalComponentStateDocument,
  type LocalComponentStateDocument,
} from '../runtime-services/component-state';
import { normalizeDocumentId } from '../runtime-services/identity';
import { errorText, standaloneDiagnostic } from './diagnostics';

/**
 * A target is a plain HTML id, never a selector. It is looked up with
 * `getElementById`, so anything that could compose a selector is rejected.
 */
const MOUNT_TARGET = /^[A-Za-z][A-Za-z0-9_-]*$/;
const MAX_TARGET_LENGTH = 256;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const CONTROL_TEXT = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_IMAGES = 64;
const MAX_IMAGE_KEY_LENGTH = 4096;
const MAX_IMAGE_MAP_BYTES = 40 * 1024 * 1024;

function parseImages(value: unknown, fail: (code: string, message: string) => void): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) {
    fail('standalone.payload.images', 'images must be a JSON object mapping image URLs to data URLs.');
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_IMAGES) {
    fail('standalone.payload.images', `images cannot contain more than ${MAX_IMAGES} entries.`);
    return undefined;
  }
  const images: Record<string, string> = Object.create(null);
  let total = 0;
  for (const [key, data] of entries) {
    if (
      !key
      || key.length > MAX_IMAGE_KEY_LENGTH
      || key === '__proto__'
      || CONTROL_TEXT.test(key)
      || typeof data !== 'string'
      || !DATA_IMAGE.test(data)
    ) {
      fail('standalone.payload.images', 'Every image entry must use a bounded URL key and a base64 raster data URL.');
      continue;
    }
    total += data.length;
    if (total > MAX_IMAGE_MAP_BYTES) {
      fail('standalone.payload.images', 'The embedded image map exceeds the 40 MiB budget.');
      return undefined;
    }
    images[key] = data;
  }
  return images;
}

export type MountPayloadParseResult =
  | { ok: true; payload: ShareableMountPayload }
  | { ok: false; diagnostics: Diagnostic[] };

/**
 * Compile capabilities are host-granted, never inferred from the source text
 * or from parameter state. Validate flags and limits with the shared reader and
 * keep only the normalized values the compiler actually consumes.
 */
function parseCompileOptions(
  value: unknown,
  fail: (code: string, message: string) => void,
): LocalCompileOptions | undefined {
  if (value === undefined) return undefined;
  const check = readLocalCompileOptions(value as LocalCompileOptions);
  if (!check.ok) {
    fail('standalone.payload.compile-options', `The payload compile options are invalid: ${check.message}`);
    return undefined;
  }
  return portableCompileOptions(value as LocalCompileOptions);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseDocumentId(
  value: unknown,
  fail: (code: string, message: string) => void,
): string | undefined {
  if (value === undefined) return undefined;
  const normalized = normalizeDocumentId(value);
  if (typeof value !== 'string' || normalized !== value) {
    fail('standalone.payload.document-id', 'The payload documentId must be a canonical 1-256 character string.');
    return undefined;
  }
  return normalized;
}

function parseRandomSeed(
  value: unknown,
  fail: (code: string, message: string) => void,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    fail('standalone.payload.random-seed', 'The payload randomSeed must be a 32-bit unsigned integer.');
    return undefined;
  }
  return value;
}

function parseComponentState(
  value: unknown,
  fail: (code: string, message: string) => void,
): LocalComponentStateDocument | undefined {
  if (value === undefined) return undefined;
  const parsed = parseLocalComponentStateDocument(value);
  if (!parsed.ok || parsed.diagnostics.length > 0) {
    const diagnostics = parsed.diagnostics;
    if (diagnostics.length === 0) {
      fail('standalone.payload.component-state', 'The payload component state is invalid.');
    }
    for (const diagnostic of diagnostics) {
      fail('standalone.payload.component-state', diagnostic.message);
    }
    return undefined;
  }
  return parsed.document;
}

function parseUnsafe(value: unknown): MountPayloadParseResult {
  const diagnostics: Diagnostic[] = [];
  const fail = (code: string, message: string): void => {
    diagnostics.push(standaloneDiagnostic(code, message));
  };

  if (!isPlainRecord(value)) {
    return {
      ok: false,
      diagnostics: [standaloneDiagnostic(
        'standalone.payload.shape',
        'The reactive-md payload must be a JSON object.',
      )],
    };
  }

  if (value.version !== 1 && value.version !== 2) {
    fail('standalone.payload.version', 'The reactive-md payload must use version 1 or 2.');
  }
  if (value.version === 2 && value.restoration === undefined) fail('standalone.payload.requirements', 'Version 2 requires restoration contracts.');
  if (value.version === 1 && (value.restoration !== undefined || value.resources !== undefined)) fail('standalone.payload.version', 'Restoration contracts require payload version 2.');
  const target = value.target;
  if (typeof target !== 'string' || target.length === 0 || target.length > MAX_TARGET_LENGTH) {
    fail('standalone.payload.target', `The payload target must be an element id of 1-${MAX_TARGET_LENGTH} characters.`);
  } else if (!MOUNT_TARGET.test(target)) {
    fail(
      'standalone.payload.target',
      'The payload target must start with a letter and use only letters, digits, underscores or hyphens.',
    );
  }

  const source = value.source;
  if (typeof source !== 'string') {
    fail('standalone.payload.source', 'The payload source must be a string.');
  }

  const locale = value.locale === undefined ? 'en' : value.locale;
  if (locale !== 'en' && locale !== 'zh') {
    fail('standalone.payload.locale', 'The payload locale must be "en" or "zh".');
  }

  const colorScheme = value.colorScheme === undefined ? 'auto' : value.colorScheme;
  if (colorScheme !== 'light' && colorScheme !== 'dark' && colorScheme !== 'auto') {
    fail('standalone.payload.color-scheme', 'The payload colorScheme must be "light", "dark" or "auto".');
  }

  const hydrate = value.hydrate === undefined ? false : value.hydrate;
  if (typeof hydrate !== 'boolean') {
    fail('standalone.payload.hydrate', 'The payload hydrate flag must be a boolean.');
  }

  const state = value.state;
  if (!isPlainRecord(state)) {
    fail('standalone.payload.state', 'The payload state must be a JSON object.');
  }
  const sourceSemantics = value.sourceSemantics;
  if (sourceSemantics !== undefined && sourceSemantics !== 'mixed-rmd-v1') {
    fail('standalone.payload.source-semantics', 'Unsupported Reactive MD source semantics.');
  }
  const legacyOptions = sourceSemantics === undefined && isPlainRecord(value.compileOptions)
    ? { enableCss: false, ...value.compileOptions }
    : value.compileOptions;
  const compileOptions = parseCompileOptions(legacyOptions, fail);
  diagnostics.push(...validateLocalExtensionRequirements(value.extensions, compileOptions?.config));
  const resources = readLocalExportResources(value.resources ?? []);
  diagnostics.push(...resources.diagnostics);
  diagnostics.push(...validateLocalRestorationRequirements(value.restoration, {
    config: compileOptions?.config, source: typeof source === 'string' ? source : '', resources: resources.resources,
  }));
  const images = parseImages(value.images, fail);
  const documentId = parseDocumentId(value.documentId, fail);
  const randomSeed = parseRandomSeed(value.randomSeed, fail);
  const componentState = parseComponentState(value.componentState, fail);
  const macroState = value.macroState === undefined ? undefined : parseLocalMacroState(value.macroState);
  if (macroState && !macroState.ok) diagnostics.push(...macroState.diagnostics);

  if (diagnostics.length > 0) return { ok: false, diagnostics };

  // Build a fresh object: unknown keys and inherited data never reach mount.
  const payload: ShareableMountPayload = {
    ...(typeof value.precompiled === 'string' ? { precompiled: value.precompiled } : {}),
    version: value.version as 1 | 2,
    ...(sourceSemantics === 'mixed-rmd-v1' ? { sourceSemantics } : {}),
    target: target as string,
    source: source as string,
    state: state as unknown as LocalStateFile,
    ...(macroState?.ok ? { macroState: macroState.file } : {}),
    locale: locale as 'en' | 'zh',
    colorScheme: colorScheme as 'light' | 'dark' | 'auto',
    hydrate: hydrate as boolean,
    ...(compileOptions === undefined ? {} : { compileOptions }),
    ...(value.extensions === undefined ? {} : { extensions: value.extensions as ShareableMountPayload['extensions'] }),
    ...(value.restoration === undefined ? {} : { restoration: value.restoration as ShareableMountPayload['restoration'], resources: resources.resources }),
    ...(images && Object.keys(images).length > 0 ? { images } : {}),
    ...(documentId === undefined ? {} : { documentId }),
    ...(randomSeed === undefined ? {} : { randomSeed }),
    ...(componentState === undefined ? {} : { componentState }),
  };
  return { ok: true, payload };
}

/**
 * Validate the JSON payload embedded by a shareable HTML export. This is a
 * plain-data parser: the source text is never executed and no field is ever
 * interpolated into HTML or a selector.
 */
export function parseMountPayload(value: unknown): MountPayloadParseResult {
  try {
    return parseUnsafe(value);
  } catch (error) {
    return {
      ok: false,
      diagnostics: [standaloneDiagnostic(
        'standalone.payload.invalid',
        `The reactive-md payload could not be read: ${errorText(error)}`,
      )],
    };
  }
}

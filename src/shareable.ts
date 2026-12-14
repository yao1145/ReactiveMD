import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { OFFLINE_IR_PIN, sealOfflineIr } from './precompiled';
import { compileLocal } from './local/compilation/compiler';
import { readLocalCompileOptions } from './assemblies/default-options';
import { portableCompileOptions } from './local/configuration/portable-options';
import { compatibleDocumentExpressions } from './export/document-expressions';
import { getLocalComponentRegistry } from './assemblies/default-registry';
import type { LocalExtensionRequirements } from './sdk/types';
import { validateLocalExtensionRequirements } from './export/requirements';
import { validateLocalRestorationRequirements, type LocalRestorationRequirements } from './export/restoration';
import type { LocalStyleResource } from './sdk/theme';
import { sha256Utf16 } from './contracts/sha256-utf16';
import { MACRO_SYMBOL_PREFIX } from './local/evaluation/expression/internal-names';
import {
  localSourceDigest,
  parseLocalMacroState,
  resolveLocalState,
  type LocalMacroStateFile,
  type LocalStateFile,
  type LocalStateGenerator,
} from './local/runtime/state';
import type { Diagnostic, LocalCompileOptions, LocalCompileResult, LocalDocument, LocalHtmlPolicy, LocalValue } from './local/types';
import {
  parseLocalComponentStateDocument,
  type LocalComponentStateDocument,
} from './runtime-services/component-state';
import { normalizeDocumentId } from './runtime-services/identity';

/** Version of the single-file HTML envelope, not of the document syntax. */
export const SHAREABLE_HTML_FORMAT = 'reactive-md-html/v1' as const;
export const SHAREABLE_HTML_FORMAT_V2 = 'reactive-md-html/v2' as const;

export type ShareableHtmlMode = 'interactive' | 'static';
export type ShareableAssetMode = 'inline' | 'omit';

export interface ShareableMountPayload {
  version: 1 | 2;
  /** Opaque build artifact; accepted only by its matching exported runtime. */
  precompiled?: string;
  /** Source interpretation, independent of the restoration envelope. */
  sourceSemantics?: 'mixed-rmd-v1';
  target: string;
  source: string;
  state: LocalStateFile;
  macroState?: LocalMacroStateFile;
  locale: 'en' | 'zh';
  colorScheme: 'light' | 'dark' | 'auto';
  hydrate: boolean;
  /** Capability flags and limits the document was compiled with. */
  compileOptions?: LocalCompileOptions;
  /** Installed component contracts required before applying saved state. */
  extensions?: LocalExtensionRequirements;
  restoration?: LocalRestorationRequirements;
  resources?: readonly LocalStyleResource[];
  /** Verified relative image URL -> inline raster data URL. */
  images?: Readonly<Record<string, string>>;
  /** Stable document identity used to scope component state. */
  documentId?: string;
  /** Document-level seed for component randomness. */
  randomSeed?: number;
  /** Validated component-state sidecar restored by the standalone runtime. */
  componentState?: LocalComponentStateDocument;
}

export interface ShareableHtmlOptions {
  /** Plain text title; it is escaped by this function. */
  title: string;
  source: string;
  state: LocalStateFile;
  /** Private macro values for interactive output, rendered in staticMarkup for hydration. */
  macroState?: LocalMacroStateFile;
  /** Trusted static markup. Render it with the same CSS and Extended HTML grants as the export. */
  staticMarkup: string;
  /** Trusted host stylesheet, normally the built reactive-md.css. */
  css: string;
  /** Defaults to interactive output. */
  mode?: ShareableHtmlMode;
  /** Required for interactive output; the standalone IIFE source. */
  runtimeScript?: string;
  /** Trusted host's original compilation, before applying saved runtime state. */
  compiled?: Extract<LocalCompileResult, { ok: true }>;
  locale?: 'en' | 'zh';
  colorScheme?: 'light' | 'dark' | 'auto';
  generator?: LocalStateGenerator;
  assets?: ShareableAssetMode;
  /** Diagnostics shown in authoring tools; the HTML only records the count. */
  imageCount?: number;
  /** Verified relative image URLs and their inline raster data URLs. */
  images?: Readonly<Record<string, string>>;
  /** Stable document identity used to scope component state in interactive output. */
  documentId?: string;
  /** Document-level seed for component randomness in interactive output. */
  randomSeed?: number;
  /** Component-state sidecar embedded for interactive output. */
  componentState?: LocalComponentStateDocument;
  notices?: string;
  targetId?: string;
  /**
   * Capabilities granted by the host and used to compile this document.
   * Interactive exports replay them after state restoration.
   */
  compileOptions?: LocalCompileOptions;
  /** Companion component requirements, separate from the v1 state format. */
  extensions?: LocalExtensionRequirements;
  /** v2 envelopes verify these contracts and resources before state recovery. */
  restoration?: LocalRestorationRequirements;
  resources?: readonly LocalStyleResource[];
}

export interface LocalStateBaselineResult {
  document: LocalDocument;
  state: Readonly<Record<string, LocalValue>>;
}

export type LocalStateBaselineOutcome =
  | { ok: true; baseline: LocalStateBaselineResult }
  | { ok: false; diagnostics: Diagnostic[] };

const TARGET_ID = /^[A-Za-z][A-Za-z0-9_-]*$/;
const LANG_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const CONTROL_TEXT = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_EMBEDDED_IMAGES = 64;
// Base64 plus per-entry prefixes must still fit the CLI's 24 MiB raw budget.
const MAX_EMBEDDED_IMAGE_BYTES = 40 * 1024 * 1024;
const MAX_IMAGE_KEY_LENGTH = 4096;

function escapeHtml(value: string, attribute = false): string {
  let escaped = value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  if (attribute) {
    escaped = escaped.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  return escaped;
}

function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

/**
 * Escape JavaScript source for an inline `<script>` element. The result keeps
 * the original values in strings, template literals and regular expression
 * literals, including `u`/`v` patterns. It prevents `</script` from closing
 * the element and blocks the `<!--` + `<script` sequence that puts the HTML
 * tokenizer into the double-escaped state where `</script>` is plain text.
 */
export function escapeInlineScript(script: string): string {
  return script
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\u0021--')
    .replace(/<script/gi, '<\\u0073cript');
}

function escapeMeta(value: string): string {
  return escapeHtml(value, true);
}

/** Escape JSON so it cannot terminate its script element or form HTML text. */
export function serializeForScript(value: unknown): string {
  const json = JSON.stringify(value);
  if (typeof json !== 'string') throw new TypeError('Cannot serialize a non-JSON value for an inline script.');
  return json.replace(/[<>&\u2028\u2029]/g, (character) => {
    switch (character) {
      case '<':
        return '\\u003c';
      case '>':
        return '\\u003e';
      case '&':
        return '\\u0026';
      case '\u2028':
        return '\\u2028';
      default:
        return '\\u2029';
    }
  });
}

function cloneValue(value: LocalValue): LocalValue {
  return Array.isArray(value) ? value.slice() : value;
}

/**
 * Validate host compile options and emit only the values that affect compilation
 * and budgets. Unknown or inherited keys never reach the exported payload.
 */
function normalizeCompileOptions(input: LocalCompileOptions | undefined): LocalCompileOptions | undefined {
  try { return portableCompileOptions(input); }
  catch (error) {
    throw new TypeError(`createShareableHtml received invalid compileOptions: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Inline RMD export has one policy in addition to each fragment's policy. */
function envelopePolicy(interactive: boolean, policy: LocalHtmlPolicy): string {
  const frame = policy.enableExtendedHtml ? 'frame-src about: data: blob:' : "frame-src 'none'";
  const script = interactive
    ? "script-src 'unsafe-inline'" + (policy.enableJavaScript ? " 'wasm-unsafe-eval'" : '')
    : "script-src 'none'";
  const workers = interactive && policy.enableJavaScript ? 'worker-src blob:' : "worker-src 'none'";
  const network = interactive ? "connect-src 'none'; media-src 'none'; " : '';
  return `default-src 'none'; img-src data:; style-src 'unsafe-inline'; ${script}; font-src data:; ${network}object-src 'none'; ${frame}; ${workers}; base-uri 'none'; form-action 'none'`;
}

function checkSnapshotCapabilities(markup: string, policy: LocalHtmlPolicy): void {
  if (policy.enableCss && policy.enableExtendedHtml) return;
  if (!/data-(?:rmd-(?:snapshot|author)-css|extended-html)/i.test(markup)) return;
  const pending: DefaultTreeAdapterTypes.ChildNode[] = [...parseFragment(markup).childNodes];
  while (pending.length) {
    const node = pending.pop()!;
    if (!defaultTreeAdapter.isElementNode(node)) continue;
    for (const { name, value } of node.attrs) {
      if (!policy.enableCss && (name === 'data-rmd-snapshot-css'
        || node.tagName === 'style' && name === 'data-rmd-author-css')) {
        throw new TypeError('Render staticMarkup with author CSS disabled before exporting with enableCss: false.');
      }
      if (!policy.enableExtendedHtml && name === 'data-extended-html' && (value === 'direct' || value === 'sandbox')) {
        throw new TypeError('Render staticMarkup with Extended HTML disabled before exporting with enableExtendedHtml: false.');
      }
    }
    for (const child of node.childNodes) pending.push(child);
  }
}

function embeddedImages(images: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
  if (images === undefined) return undefined;
  if (!images || typeof images !== 'object' || Array.isArray(images)) {
    throw new TypeError('images must be an object mapping relative URLs to data: image URLs.');
  }
  const entries = Object.entries(images);
  if (entries.length > MAX_EMBEDDED_IMAGES) {
    throw new RangeError(`images cannot contain more than ${MAX_EMBEDDED_IMAGES} entries.`);
  }
  let total = 0;
  for (const [key, value] of entries) {
    if (!key || key.length > MAX_IMAGE_KEY_LENGTH || CONTROL_TEXT.test(key) || key === '__proto__') {
      throw new TypeError('Every image key must be a bounded, control-free URL.');
    }
    if (typeof value !== 'string' || !DATA_IMAGE.test(value)) {
      throw new TypeError(`The image map for "${key}" must contain a base64 PNG, JPEG, GIF or WebP data URL.`);
    }
    total += value.length;
    if (total > MAX_EMBEDDED_IMAGE_BYTES) {
      throw new RangeError('The embedded image map exceeds the 40 MiB budget.');
    }
  }
  return Object.fromEntries(entries);
}

/**
 * Rebase public binding defaults onto a validated exported state. The exported
 * document then has one baseline for first render, refresh and Reset instead of
 * silently resetting a shared export to values the author did not select.
 */
export function resolveLocalStateBaseline(
  document: LocalDocument,
  state: LocalStateFile,
  macroState?: unknown,
): LocalStateBaselineOutcome {
  const resolved = resolveLocalState(document, state, { macroState });
  if (!resolved.ok) return resolved;

  // Related slots reset together. Keep their authored values if one slot
  // already resets to an authored value because it is private.
  const authoredResetKeys = new Set(Object.keys(resolved.state).filter(key => key.startsWith(MACRO_SYMBOL_PREFIX)));
  const related = new Map<string, string[]>();
  if (authoredResetKeys.size) {
    for (const { nodeId, lower, upper } of document.kernel?.slotRelations ?? []) {
      const slots = document.bindingSlots?.[nodeId];
      const lowerKey = slots?.[lower];
      const upperKey = slots?.[upper];
      if (!lowerKey || !upperKey) continue;
      const lowerPeers = related.get(lowerKey) ?? [];
      lowerPeers.push(upperKey);
      related.set(lowerKey, lowerPeers);
      const upperPeers = related.get(upperKey) ?? [];
      upperPeers.push(lowerKey);
      related.set(upperKey, upperPeers);
    }
    for (const key of authoredResetKeys) {
      for (const peer of related.get(key) ?? []) authoredResetKeys.add(peer);
    }
  }

  const bindings: LocalDocument['bindings'] = {};
  const initialState: Record<string, LocalValue> = { ...document.initialState };
  for (const [key, binding] of Object.entries(document.bindings)) {
    if (authoredResetKeys.has(key) || !Object.hasOwn(resolved.state, key)) {
      bindings[key] = binding;
      continue;
    }
    bindings[key] = { ...binding, initial: cloneValue(resolved.state[key]) };
    initialState[key] = cloneValue(resolved.state[key]);
  }

  return {
    ok: true,
    baseline: {
      document: { ...document, bindings, initialState },
      state: resolved.state,
    },
  };
}

const EXPORT_SHELL_CSS = `
:root { color-scheme: light; background: #f5f7fb; }
html, body { margin: 0; }
body.reactive-md-export {
  min-height: 100vh;
  padding: clamp(16px, 4vw, 48px);
  background: #f5f7fb;
  color: #17233d;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
}
.reactive-md-export-root { max-width: 840px; margin: 0 auto; }
@media print {
  :root, html, body.reactive-md-export { background: #fff !important; }
  body.reactive-md-export { min-height: 0; padding: 0 !important; }
  .reactive-md-export-root { max-width: none !important; margin: 0 !important; }
}
`;

/**
 * Build the deterministic single-file HTML envelope. Caller-provided markup and
 * runtime code are trusted build artifacts; all metadata and JSON are escaped.
 */
export function createShareableHtml(options: ShareableHtmlOptions): string {
  const compileOptions = normalizeCompileOptions(options.compileOptions);
  const supplied = options.compiled;
  const declarations = compileOptions?.documentExpressionsV2 ?? compileOptions?.documentExpressions;
  const projection = supplied ?? (declarations && compileLocal(options.source, compileOptions));
  if (declarations || (supplied?.ok && (supplied.document.documentExpressions || supplied.document.documentExpressionsV2))) {
    if (!projection?.ok || projection.document.source !== options.source
      || !compatibleDocumentExpressions(projection.document, declarations, getLocalComponentRegistry(compileOptions?.config))) {
      throw new TypeError('Document expressions require a matching compiled source, declaration contract and dependencies.');
    }
  }
  const targetId = options.targetId ?? 'reactive-md-document';
  if (!TARGET_ID.test(targetId)) {
    throw new TypeError('targetId must start with a letter and contain only letters, digits, underscores or hyphens.');
  }
  const mode: ShareableHtmlMode = options.mode === 'static' ? 'static' : 'interactive';
  if (!options.staticMarkup.trim()) {
    throw new TypeError('createShareableHtml requires rendered document markup.');
  }
  if (!options.css.trim()) {
    throw new TypeError('createShareableHtml requires the document stylesheet.');
  }
  if (options.state.sourceDigest !== localSourceDigest(options.source)) {
    throw new Error('The state file does not belong to the exported source.');
  }
  if (mode === 'interactive' && !options.runtimeScript?.trim()) {
    throw new TypeError('Interactive HTML requires the standalone runtime script.');
  }
  let macroState: LocalMacroStateFile | undefined;
  if (mode === 'interactive' && options.macroState !== undefined) {
    const parsed = parseLocalMacroState(options.macroState);
    if (!parsed.ok) throw new TypeError(parsed.diagnostics.map(item => item.message).join(' '));
    if (parsed.file.sourceDigest !== sha256Utf16(options.source)) {
      throw new TypeError('The macro state belongs to a different source.');
    }
    macroState = parsed.file;
  }

  const extensionErrors = validateLocalExtensionRequirements(options.extensions, compileOptions?.config);
  extensionErrors.push(...validateLocalRestorationRequirements(options.restoration, {
    config: compileOptions?.config, source: options.source, resources: options.resources,
  }));
  if (extensionErrors.length) throw new TypeError(extensionErrors.map(item => item.message).join(' '));
  const optionCheck = readLocalCompileOptions(compileOptions);
  if (!optionCheck.ok) {
    // normalizeCompileOptions already validated the same payload.
    throw new TypeError(`createShareableHtml received invalid compileOptions: ${optionCheck.message}`);
  }
  checkSnapshotCapabilities(options.staticMarkup, optionCheck.html);

  const documentId = options.documentId === undefined
    ? undefined
    : normalizeDocumentId(options.documentId);
  if (options.documentId !== undefined && documentId === undefined) {
    throw new TypeError('createShareableHtml received an invalid documentId.');
  }
  let randomSeed: number | undefined;
  if (options.randomSeed !== undefined) {
    if (!Number.isInteger(options.randomSeed) || options.randomSeed < 0 || options.randomSeed > 0xffffffff) {
      throw new TypeError('createShareableHtml received an invalid randomSeed; expected a 32-bit unsigned integer.');
    }
    randomSeed = options.randomSeed;
  }
  let componentState: LocalComponentStateDocument | undefined;
  if (options.componentState !== undefined) {
    const parsed = parseLocalComponentStateDocument(options.componentState);
    if (!parsed.ok || parsed.diagnostics.length > 0) {
      const detail = parsed.diagnostics.map((item) => item.message).join(' ');
      throw new TypeError(`createShareableHtml received an invalid component state${detail ? `: ${detail}` : '.'}`);
    }
    componentState = parsed.document;
  }

  const locale = options.locale === 'zh' ? 'zh' : 'en';
  const lang = locale === 'zh' ? 'zh-CN' : 'en';
  const colorScheme = options.colorScheme === 'light' || options.colorScheme === 'dark'
    ? options.colorScheme
    : 'auto';
  const assets = options.assets === 'omit' ? 'omit' : 'inline';
  const generator = options.generator ?? { name: 'reactive-md', version: 'unknown' };
  const images = embeddedImages(options.images);
  const imageCount = Number.isSafeInteger(options.imageCount) && (options.imageCount ?? 0) > 0
    ? String(options.imageCount)
    : String(Object.keys(images ?? {}).length);

  const interactive = mode === 'interactive';
  const payload: ShareableMountPayload = {
    version: options.restoration ? 2 : 1,
    sourceSemantics: 'mixed-rmd-v1',
    target: targetId,
    source: options.source,
    state: options.state,
    ...(macroState === undefined ? {} : { macroState }),
    locale,
    colorScheme,
    hydrate: true,
    compileOptions: { ...compileOptions, ...optionCheck.html },
    ...(options.extensions === undefined ? {} : { extensions: options.extensions }),
    ...(options.restoration === undefined ? {} : { restoration: options.restoration, resources: options.resources ?? [] }),
    ...(images ? { images } : {}),
    ...(documentId === undefined ? {} : { documentId }),
    ...(randomSeed === undefined ? {} : { randomSeed }),
    ...(componentState === undefined ? {} : { componentState }),
  };

  const policy = envelopePolicy(interactive, optionCheck.html);

  let script = options.runtimeScript ?? '';
  if (interactive && options.compileOptions?.sourcePhase !== 'streaming' && script.includes(OFFLINE_IR_PIN)) {
    const compiled = projection ?? compileLocal(options.source, payload.compileOptions);
    const sealed = sealOfflineIr(compiled, options.source, payload.compileOptions);
    if (sealed) {
      payload.precompiled = sealed.file;
      script = script.replaceAll(OFFLINE_IR_PIN, sealed.pin);
    }
  }
  const payloadScript = interactive
    ? `<script type="application/reactive-md+json" data-reactive-md-auto>${serializeForScript(payload)}</script>
<script>${escapeInlineScript(script)}</script>`
    : '';
  const notices = options.notices?.trim()
    ? `<template id="reactive-md-notices"><pre>${escapeHtml(options.notices)}</pre></template>`
    : '';
  const extensionMetadata = !interactive && options.extensions
    ? `<template id="reactive-md-extensions">${escapeHtml(JSON.stringify(options.extensions))}</template>`
    : '';

  return `<!doctype html>
<html lang="${escapeHtml(LANG_TAG.test(lang) ? lang : 'en', true)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${escapeMeta(policy)}">
<meta name="generator" content="${escapeMeta(`${generator.name} ${generator.version}`)}">
<meta name="reactive-md-html-format" content="${options.restoration ? SHAREABLE_HTML_FORMAT_V2 : SHAREABLE_HTML_FORMAT}">
<meta name="reactive-md-syntax" content="${escapeMeta(options.state.syntax)}">
<meta name="reactive-md-output" content="${mode}">
<meta name="reactive-md-state" content="${escapeMeta(options.state.sourceDigest)}">
<meta name="reactive-md-images" content="${assets}">
<meta name="reactive-md-image-count" content="${imageCount}">
<title>${escapeHtml(options.title || 'Reactive MD document')}</title>
<style>${escapeStyle(options.css)}${EXPORT_SHELL_CSS}</style>
</head>
<body class="reactive-md-export">
<div id="${targetId}" class="reactive-md-export-root">${options.staticMarkup}</div>
${payloadScript}
${extensionMetadata}
${notices}
</body>
</html>
`;
}

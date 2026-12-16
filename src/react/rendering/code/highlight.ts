import { common, createLowlight } from 'lowlight';
import latex from 'highlight.js/lib/languages/latex';
import django from 'highlight.js/lib/languages/django';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import type { Element, RootContent } from 'hast';
import { cattca, mermaid, vue } from './code-languages';

/**
 * Fenced code blocks with optional syntax highlighting and a copy button.
 *
 * Highlighting is renderer-only and never trusts source as HTML: lowlight
 * produces a hast tree whose text is escaped and whose spans have validated
 * class names. Unknown languages, oversized sources, mismatched text and
 * highlighting failures all fall back to the exact source value.
 */

/** Sources longer than this render as plain text; highlighting cost grows with input. */
export const MAX_HIGHLIGHT_CHARS = 20_000;

const MAX_HIGHLIGHT_NODES = 20_000;
const MAX_TOKEN_DEPTH = 100;

const lowlight = createLowlight(common);
lowlight.register({latex, django, dockerfile, cattca, mermaid, vue});

// Keep detection bounded to common, distinguishable grammars. Explicit language
// names can still select every registered grammar, including mixed Vue SFCs.
const AUTO_LANGUAGES = [
  'javascript', 'typescript', 'python', 'bash', 'json', 'yaml', 'sql',
  'xml', 'css', 'java', 'cpp', 'rust', 'go', 'latex', 'dockerfile', 'mermaid', 'cattca', 'django',
];

/**
 * Aliases people use in fenced code blocks. Registered highlight.js aliases
 * win; this map covers spellings that grammars do not register themselves.
 */
const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  xml: 'xml',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  css: 'css',
  md: 'markdown',
  markdown: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  tex: 'latex',
  jinja: 'django',
  jinja2: 'django',
  j2: 'django',
  docker: 'dockerfile',
  text: 'plaintext',
  txt: 'plaintext',
  plain: 'plaintext',
  nohighlight: 'plaintext',
};

export function normalizeLanguage(language: string | undefined): string | null {
  if (language === undefined) return null;
  let name = language.trim().toLowerCase();
  if (name.startsWith('language-')) name = name.slice('language-'.length);
  return name === '' ? null : name;
}

function resolveLanguage(name: string): string | null {
  const alias = Object.hasOwn(LANGUAGE_ALIASES, name) ? LANGUAGE_ALIASES[name] : undefined;
  if (alias !== undefined && lowlight.registered(alias)) return alias;
  if (lowlight.registered(name)) return name;
  return null;
}

function safeClassName(properties: Element['properties']): string | undefined {
  const raw: unknown = properties.className;
  const values: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const safe = values.filter(
    (value): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value),
  );
  return safe.length > 0 ? safe.join(' ') : undefined;
}

/**
 * Concatenate the hast text while rejecting anything that is not text or a
 * span. The result must equal the source exactly; otherwise the caller keeps
 * the original string, so whitespace and newlines cannot drift.
 */
function flattenText(children: readonly RootContent[]): string | null {
  let text = '';
  let nodes = 0;
  const stack: RootContent[] = [...children].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    nodes += 1;
    if (nodes > MAX_HIGHLIGHT_NODES) return null;
    if (node.type === 'text') {
      text += node.value;
      continue;
    }
    if (node.type !== 'element' || node.tagName !== 'span') return null;
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      stack.push(node.children[index]);
    }
  }
  return text;
}

const htmlEscapes: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;', '\r': '&#13;',
};

function renderTokens(children: readonly RootContent[], depth = 0): string {
  if (depth > MAX_TOKEN_DEPTH) {
    throw new Error('Code token tree is nested too deeply.');
  }
  let html = '';
  for (const node of children) {
    if (node.type === 'text') {
      html += node.value.replace(/[&<>"'\r]/g, char => htmlEscapes[char]);
      continue;
    }
    if (node.type === 'element' && node.tagName === 'span') {
      const className = safeClassName(node.properties);
      html += className ? '<span class="' + className + '">' : '<span>';
      html += renderTokens(node.children, depth + 1) + '</span>';
    }
  }
  return html;
}

interface CodeHighlight {
  /** Escaped point-in-time markup that can be reused across independent mounts. */
  markup?: { __html: string };
  /** Resolved grammar, including the detected language for unlabeled blocks. */
  language?: string;
}

/** Highlight explicit languages, or detect unlabeled code with bounded grammars. */
const plainCode: CodeHighlight = {};
const highlights = new Map<string, { result: CodeHighlight; size: number }>();
const MAX_HIGHLIGHT_CACHE = 1024 * 1024;
let highlightCacheSize = 0;

export function highlightCode(value: string, requested: string | null): CodeHighlight {
  if (value === '' || value.length > MAX_HIGHLIGHT_CHARS || value.includes('\0')) return plainCode;
  const resolved = requested === null ? null : resolveLanguage(requested);
  if (requested !== null && (resolved === null || resolved === 'plaintext')) return plainCode;
  const key = (resolved ?? '') + '\0' + value;
  const known = highlights.get(key);
  if (known) {
    highlights.delete(key);
    highlights.set(key, known);
    return known.result;
  }

  let result = plainCode;
  try {
    const tree = resolved === null
      ? lowlight.highlightAuto(value, {subset: AUTO_LANGUAGES})
      : lowlight.highlight(resolved, value);
    if ((resolved !== null || (tree.data?.language && (tree.data.relevance ?? 0) >= 2))
      && flattenText(tree.children) === value) {
      result = { markup: { __html: renderTokens(tree.children) }, language: resolved ?? tree.data?.language };
    }
  } catch { /* Keep the source verbatim if a grammar fails. */ }
  storeHighlight(key, result);
  return result;
}

// Worker messages carry source offsets and CSS class names, never HTML or
// document text. Only this realm escapes the exact string it will display.
// Positive words are UTF-16 end offsets, negative words are one-based
// scope ids, and zero closes a span. No per-token objects need to be cloned.
export function prepareTokens(language: string, value: string, ids: Map<string, number>): number[] | undefined {
  const resolved = resolveLanguage(language);
  if (!resolved || resolved === 'plaintext' || !value || value.length > MAX_HIGHLIGHT_CHARS || value.includes('\0')) return;
  try {
    const { children } = lowlight.highlight(resolved, value);
    if (flattenText(children) !== value) return;
    const tape: number[] = [];
    let offset = 0;
    function visit(nodes: readonly RootContent[], depth: number) {
      if (depth > MAX_TOKEN_DEPTH) throw new RangeError();
      for (const node of nodes) {
        if (node.type === 'text') {
          if (node.value) tape.push(offset += node.value.length);
        } else if (node.type === 'element') {
          const name = safeClassName(node.properties) ?? '';
          let id = ids.get(name);
          if (id === undefined) {
            id = ids.size + 1;
            ids.set(name, id);
          }
          tape.push(-id);
          visit(node.children, depth + 1);
          tape.push(0);
        }
      }
    }
    visit(children, 0);
    return tape;
  } catch { return; }
}

export function readTokens(value: string, tape: Int32Array, scopes: readonly string[]): string | undefined {
  if (tape.length > MAX_HIGHLIGHT_NODES * 2) return;
  let offset = 0, depth = 0, html = '';
  for (const token of tape) {
    if (token > 0) {
      if (token <= offset || token > value.length) return;
      html += value.slice(offset, token).replace(/[&<>"'\r]/g, char => htmlEscapes[char]);
      offset = token;
    } else if (!token) {
      if (--depth < 0) return;
      html += '</span>';
    } else {
      if (++depth > MAX_TOKEN_DEPTH) return;
      const name = scopes[-token - 1];
      if (typeof name !== 'string' || name.length > 256 || !/^[A-Za-z0-9_ -]*$/.test(name)) return;
      html += name ? '<span class="' + name + '">' : '<span>';
    }
  }
  return offset === value.length && !depth ? html : undefined;
}

export function primeHighlight(language: string, value: string, tape: Int32Array, scopes: readonly string[]): void {
  const resolved = resolveLanguage(language);
  if (!resolved || resolved === 'plaintext') return;
  const key = resolved + '\0' + value;
  if (highlights.has(key)) return;
  const html = readTokens(value, tape, scopes);
  if (html !== undefined) storeHighlight(key, { markup: { __html: html }, language: resolved });
}

function storeHighlight(key: string, result: CodeHighlight): void {
  const size = key.length + (result.markup?.__html.length ?? 0) + 64;
  if (size <= MAX_HIGHLIGHT_CACHE) {
    highlights.set(key, { result, size });
    highlightCacheSize += size;
    while (highlightCacheSize > MAX_HIGHLIGHT_CACHE) {
      const oldest = highlights.keys().next().value!;
      highlightCacheSize -= highlights.get(oldest)!.size;
      highlights.delete(oldest);
    }
  }
}

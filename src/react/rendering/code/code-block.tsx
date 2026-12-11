import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { common, createLowlight } from 'lowlight';
import latex from 'highlight.js/lib/languages/latex';
import django from 'highlight.js/lib/languages/django';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import type { Element, RootContent } from 'hast';
import { useLocalize } from '../../localization';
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
const COPY_FEEDBACK_MS = 2_000;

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

function normalizeLanguage(language: string | undefined): string | null {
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

function highlightCode(value: string, requested: string | null): CodeHighlight {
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
  return result;
}

/* ------------------------------------------------------------------ copy */

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || document.body === null) return false;

  const active = document.activeElement;
  const selection = typeof window === 'undefined' ? null : window.getSelection();
  const ranges: Range[] = [];
  if (selection !== null) {
    for (let index = 0; index < selection.rangeCount; index += 1) {
      ranges.push(selection.getRangeAt(index).cloneRange());
    }
  }

  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.left = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);

  let copied = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, area.value.length);
    copied = typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    area.remove();
    if (active !== null && typeof (active as HTMLElement).focus === 'function') {
      try {
        (active as HTMLElement).focus({ preventScroll: true });
      } catch {
        // Focus restoration is best effort; the copy result already stands.
      }
    }
    if (selection !== null) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
  return copied;
}

async function writeClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard
    && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopy(text);
    }
  }
  return legacyCopy(text);
}

/* ------------------------------------------------------------- component */

type CopyFeedback = 'idle' | 'success' | 'error';

interface CopyFeedbackState {
  /** The source value the feedback belongs to. */
  value: string;
  state: CopyFeedback;
}

export interface CodeBlockViewProps {
  value: string;
  language?: string;
  mode: 'interactive' | 'static';
  /** Renderer-validated P0 HTML attributes, never raw source attributes. */
  htmlProps?: Record<string, string>;
}

const SAFE_LANGUAGE_CLASS = /^[a-z0-9][a-z0-9+#._-]*$/;

export function CodeBlockView({ value, language, mode, htmlProps }: CodeBlockViewProps): ReactElement {
  const t = useLocalize();
  const requested = normalizeLanguage(language);
  const highlight = useMemo(() => highlightCode(value, requested), [value, requested]);
  const [feedback, setFeedback] = useState<CopyFeedbackState>({ value, state: 'idle' });
  const valueRef = useRef(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  valueRef.current = value;
  // A stale success label never survives into a different source value, even
  // for the frame before the reset effect runs.
  const feedbackState: CopyFeedback = feedback.value === value ? feedback.state : 'idle';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // A new source value belongs to a new block state: drop any old feedback and
  // invalidate in-flight copies before they can report against the new value.
  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setFeedback(current => current.value === value ? current : { value, state: 'idle' });
  }, [value]);

  const copy = useCallback(async (): Promise<void> => {
    const expected = value;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const ok = await writeClipboard(expected);
    if (!mountedRef.current || valueRef.current !== expected) return;
    setFeedback({ value: expected, state: ok ? 'success' : 'error' });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (!mountedRef.current) return;
      setFeedback((current) => (
        current.value === expected ? { value: expected, state: 'idle' } : current
      ));
    }, COPY_FEEDBACK_MS);
  }, [value]);

  const label = language !== undefined && language.trim() !== '' ? language.trim() : highlight.language ?? t('Text', '文本');
  const classLanguage = requested ?? highlight.language;
  const codeClass = [
    highlight.markup ? 'hljs' : '',
    classLanguage && SAFE_LANGUAGE_CLASS.test(classLanguage) ? `language-${classLanguage}` : '',
  ].filter((item) => item !== '').join(' ') || undefined;

  const feedbackText = feedbackState === 'success'
    ? t('Copied', '已复制')
    : feedbackState === 'error' ? t('Copy failed', '复制失败') : '';

  return (
    <div className="md-code-block" data-code-mode={mode}>
      <div className="md-code-block-toolbar">
        <span className="md-code-block-language">{label}</span>
        {mode === 'interactive' && (
          <>
            <span
              className="md-code-block-feedback"
              data-state={feedbackState}
              role="status"
              aria-live="polite"
            >
              <span key={feedbackState} className="md-code-block-feedback-text">
                {feedbackText}
              </span>
            </span>
            <button
              type="button"
              className="md-code-block-copy"
              data-rmd-appearance="custom"
              data-copy-state={feedbackState}
              aria-label={t('Copy code', '复制代码')}
              onClick={() => {
                void copy();
              }}
            >
              <span key={feedbackState} className="md-code-block-copy-icon" aria-hidden="true">
                {feedbackState === 'success' ? (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                ) : feedbackState === 'error' ? (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 8v5" />
                    <path d="M12 16.5h.01" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
              </span>
              {t('Copy', '复制')}
            </button>
          </>
        )}
      </div>
      <pre className="md-code" {...htmlProps}>
        {highlight.markup
          ? <code className={codeClass} dangerouslySetInnerHTML={highlight.markup} />
          : <code className={codeClass}>{value}</code>}
      </pre>
    </div>
  );
}

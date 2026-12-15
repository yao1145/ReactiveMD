import type { Diagnostic, LocalCompileOptions, LocalDocument, LocalNode, LocalValueKind, SourceRange } from '../types';
import { scanDocumentCall } from '../evaluation/expression/document-call';
import { RESERVED_NAMES } from '../evaluation/expression/compile';
import { ITERATION_NAMES } from '../evaluation/expression/syntax';
import { activeLocalFontAliases, LOCAL_TEXT_COMPONENT_ID, localTextFontChoices } from '../../contracts/font-aliases';
import { compileDocumentForAnalysis } from '../../compiler/core/semantics/document-compile';
import { readLocalCompileOptions } from '../../assemblies/default-options';
import type { LocalComponentSchema, LocalPropSchema } from '../../assemblies/default-schema';
import { requiresSourceAttribute } from './authoring-requirements';
import {
  closingTagOf,
  decodedAttribute,
  expressionIdentifiers,
  isIdentifierPart,
  isIdentifierStart,
  isWhitespace,
  quotedAttributeEnd,
  rawInterpolations,
  readTagAt,
  type IdentifierRange,
  type RawAttribute,
  type RawInterpolation,
  type RawTag,
} from './authoring-syntax';
import { localLatexReferences } from '../evaluation/math/latex';
import { LOCAL_HTML_NAMES } from '../../contracts/html-names';
import { HTML_TABLE_NAMES } from '../html/html-table-names';
import { htmlTagEnd } from '../html/html-policy';
import { parseLocal, type ParsedLocal } from '../parsing/parser';
import { authorFunctions, recordAuthorCall, type AuthorFunction } from './author-functions';
import { LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2 } from '../../sdk/document-expressions';

/**
 * DOM-free authoring services for the local interaction syntax.
 *
 * Everything here works from the same source offsets as the parser and the
 * compiler: positions are UTF-16 code units into the original document. Active
 * syntax is taken from `parseLocal`. Code, display math, comments, escaped
 * syntax, footnotes and unknown/fallback regions produce no binding reads or
 * formatting edits; computable plot parameters use the LaTeX AST.
 *
 * Every entry point accepts the same optional `LocalCompileOptions` as the
 * preview compiler. Host components and syntax limits therefore shape analysis
 * exactly as they shape rendering, and HTML mode is treated as opaque.
 */
export interface AuthorToken {
  kind: string;
  range: SourceRange;
}

export interface AuthorBinding {
  name: string;
  declarations: SourceRange[];
  references: SourceRange[];
  /** Single schema-declared input kind, when checking document function arguments. */
  declaredKind?: LocalValueKind;
}

export interface AuthorMacroDefinition {
  name: string;
  params: readonly string[];
  outputs: readonly string[];
  range: SourceRange;
  bodyRange: SourceRange;
}

export interface AuthorAnalysis {
  tokens: AuthorToken[];
  bindings: AuthorBinding[];
  diagnostics: Diagnostic[];
  /** Host-declared signatures and their source calls. Absent with no contract. */
  functions?: readonly AuthorFunction[];
  macros?: readonly AuthorMacroDefinition[];
  /** Explicit source theme, when present. */
  theme?: string;
}

export type AuthorCompletionKind = 'tag' | 'attribute' | 'binding' | 'value';
/** New completion kinds require an explicit opt-in to preserve exhaustive maps. */
export type AuthorCompletionWithFunctions = AuthorCompletion | (Omit<AuthorCompletion, 'kind'> & { kind: 'function' });

export interface AuthorCompletion {
  label: string;
  insertText: string;
  range: SourceRange;
  kind: AuthorCompletionKind;
  detail?: string;
  /** UTF-16 position within insertText, e.g. between call parentheses. */
  cursorOffset?: number;
}

export interface AuthorRename {
  source: string;
  edits: { range: SourceRange; text: string }[];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Mirrors the compiler's repeated-name guard. */
const MAX_NAME_LENGTH = 128;
const MACRO_AUTHOR_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MACRO_AUTHOR_ARGUMENT = /^[a-z][a-z0-9]*$/;

function macroDefinitions(source: string, nodes: readonly LocalNode[]): AuthorMacroDefinition[] {
  const definitions = new Map<string, AuthorMacroDefinition>();
  const signature = (raw = '') => [...new Set(raw.split(',').map(name => name.trim())
    .filter(name => MACRO_AUTHOR_ARGUMENT.test(name) && name.length <= MAX_NAME_LENGTH && !RESERVED_NAMES.has(name)))].slice(0, 20);
  for (const node of nodes) {
    if (node.type !== 'component' || node.name !== 'macro') continue;
    const name = node.attrs?.name ?? '';
    if (name.length > MAX_NAME_LENGTH || !MACRO_AUTHOR_NAME.test(name) || definitions.has(name)) continue;
    const opening = readTagAt(source, node.range.start);
    const closing = opening && closingTagOf(source, node, opening.end);
    if (!opening || !closing) continue;
    definitions.set(name, {
      name,
      params: signature(node.attrs?.params).filter(param => param !== 'macro'),
      outputs: signature(node.attrs?.outputs),
      range: sortedRange(node.range),
      bodyRange: { start: opening.end, end: closing.start },
    });
    if (definitions.size === 50) break;
  }
  return [...definitions.values()];
}

const INACTIVE_NODE_TYPES = new Set([
  'code', 'inlineCode', 'math', 'inlineMath', 'fallback', 'comment', 'footnoteDefinition',
  'authorCss', 'authorJavaScript', 'extendedHtmlRaw',
  // A raw-body container body is opaque source: no tags, attributes,
  // interpolations, bindings, comments or completions come from it.
  'rawBody',
]);

/** Parse-level failures leave parts of the document opaque, so renaming is unsafe. */
const UNSAFE_RENAME_CODES = new Set([
  'local.version.unsupported', 'local.version.malformed', 'local.version.duplicate', 'local.version.placement',
  'local.parse',
  'local.interpolation',
  'local.tag.unclosed',
  'local.tag.mismatch',
  'local.tag.closing',
  'local.tag.shape',
  'local.attribute',
  'local.budget',
]);

function validBindingName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_NAME_LENGTH && IDENTIFIER.test(name) && !RESERVED_NAMES.has(name);
}

function sortedRange(range: SourceRange): SourceRange {
  return { start: range.start, end: range.end };
}

function compileDiagnostics(source: string, options?: LocalCompileOptions): Diagnostic[] {
  try {
    return compileDocumentForAnalysis(source, options).diagnostics;
  } catch {
    // A compiler defect must not make the editor unusable; the caller still
    // gets an empty analysis rather than a rejected promise/exception.
    return [];
  }
}

function validAuthoringOptions(options: LocalCompileOptions | undefined): boolean {
  return readLocalCompileOptions(options).ok;
}

interface AnalysisData {
  tokens: AuthorToken[];
  bindings: AuthorBinding[];
  references: IdentifierRange[];
  mathReferences: IdentifierRange[];
}

function collectInactive(nodes: LocalNode[], out: SourceRange[] = []): SourceRange[] {
  for (const node of nodes) {
    if (INACTIVE_NODE_TYPES.has(node.type)) out.push(sortedRange(node.range));
    if (node.type !== 'fallback' && node.children) collectInactive(node.children, out);
  }
  return out;
}

// Comments are dropped by the public parser. Shield literal regions and tag
// attributes before recovering their source ranges for highlighting/completion.
function commentRanges(source: string, nodes: LocalNode[]): SourceRange[] {
  const shields = collectInactive(nodes);
  const visit = (list: LocalNode[]): void => {
    for (const node of list) {
      if (node.type === 'component' || node.type === 'hostComponent') {
        const tag = readTagAt(source, node.range.start);
        if (tag) shields.push({ start: tag.start, end: tag.end });
      }
      if (node.type !== 'fallback' && node.children) visit(node.children);
    }
  };
  visit(nodes);
  shields.sort((a, b) => a.start - b.start || b.end - a.end);
  const result: SourceRange[] = [];
  let cursor = 0;
  let shieldIndex = 0;
  while (cursor < source.length) {
    const start = source.indexOf('<!--', cursor);
    if (start < 0) break;
    while (shieldIndex < shields.length && shields[shieldIndex].end <= start) shieldIndex++;
    const shield = shields[shieldIndex];
    if (shield && shield.start <= start) { cursor = shield.end; continue; }
    const close = source.indexOf('-->', start + 4);
    const end = close < 0 ? source.length : close + 3;
    result.push({ start, end });
    cursor = end;
  }
  return result;
}

function authoringProps(name: string, hostComponents: readonly LocalComponentSchema[]): Readonly<Record<string, LocalPropSchema>> | undefined {
  return hostComponents.find(component => component.name === name)?.props;
}

function buildAnalysisData(source: string, nodes: LocalNode[], hostComponents: readonly LocalComponentSchema[],
  metadata?: Pick<LocalDocument, 'computations' | 'themeRange'>, functions?: AuthorFunction[]): AnalysisData {
  // Rendering removes declarations from nodes. Their source ranges let author
  // tools recover the original tags without parsing the document again.
  const recovered: LocalNode[] = [];
  if (metadata?.themeRange) recovered.push({type:'component',name:'theme',id:'author-theme',range:metadata.themeRange});
  for (const entry of Object.values(metadata?.computations ?? {})) {
    recovered.push({type:'component',name:entry.kind,id:entry.nodeId,range:entry.range});
  }
  const roots = recovered.length ? nodes.concat(recovered) : nodes;
  const visitedTags = new Set<number>();
  const tokens: AuthorToken[] = [];
  const declarations = new Map<string, SourceRange[]>();
  const declaredKinds = functions ? new Map<string, LocalValueKind>() : undefined;
  const references: IdentifierRange[] = [];
  const mathReferences: IdentifierRange[] = [];
  let macroBody = false;
  const recordReference = (reference: IdentifierRange) => {
    if (!macroBody) references.push(reference);
  };

  const addDeclaration = (name: string, range: SourceRange, kind?: LocalValueKind): void => {
    if (macroBody) return;
    if (kind) declaredKinds?.set(name, kind);
    const list = declarations.get(name);
    if (list) list.push(sortedRange(range));
    else declarations.set(name, [sortedRange(range)]);
  };

  const visitComponent = (node: LocalNode, _parent?: string): void => {
    if (visitedTags.has(node.range.start)) return;
    const tag = readTagAt(source, node.range.start);
    if (!tag || tag.closing) return;
    visitedTags.add(node.range.start);
    tokens.push({ kind: 'tag', range: sortedRange(tag.nameRange) });
    const component = hostComponents.find(entry => entry.name === node.name);
    const slots = component?.bindings && Object.values(component.bindings);
    for (const attribute of tag.attrs) {
      tokens.push({ kind: 'attribute', range: sortedRange(attribute.nameRange) });
      if (!attribute.valueRange) continue;
      const prop = component?.props[attribute.name];
      const macroUse = node.type === 'component' && node.name === 'use';
      const bindAttribute = slots?.find(binding => binding.bind === attribute.name
        && (binding.requiresAttributes ?? []).every(name => tag.attrs.some(attr => attr.name === name)));
      const namedValue = (node.name === 'computed' || node.name === 'const' || node.name === 'external') && attribute.name === 'name';
      const rawValue = source.slice(attribute.valueRange.start, attribute.valueRange.end);
      const decoded = decodedAttribute(source, attribute.valueRange);
      if (component?.rules?.some(rule => rule.kind === 'validation-rule' && rule.fields === attribute.name)) {
        for (const match of decoded.text.matchAll(/\S+/g)) {
          if (!validBindingName(match[0])) continue;
          const range = { start: decoded.offsets[match.index], end: decoded.offsets[match.index + match[0].length] };
          recordReference({ name: match[0], range });
          tokens.push({ kind: 'binding', range });
        }
        continue;
      }
      const mappedOutput = macroUse && attribute.name.startsWith('bind-');
      const segments = (prop && !prop.static) || (macroUse && !mappedOutput && attribute.name !== 'macro')
        ? rawInterpolations(decoded.text, 0, decoded.text.length)
        : [];
      if (functions?.[0]?.protocol === LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2
        && (node.name === 'computed' || node.name === 'const') && attribute.name === 'value') {
        const open = decoded.text.search(/\S/);
        if (open >= 0 && decoded.text.startsWith('{{', open)) {
          const end = segments[0]?.innerEnd ?? decoded.text.length;
          if (!segments.length || !decoded.text.slice(segments[0].end).trim()) {
            recordAuthorCall(functions, decoded.text, open + 2, end, decoded.offsets);
          }
        }
      }
      if (segments.length > 0) {
        const rowScope = component?.rules?.some(rule => rule.kind === 'scoped-expressions'
          && rule.scope === 'row' && rule.attributes.includes(attribute.name)
          || rule.kind === 'row-values' && rule.key === attribute.name)
          && !component.rules.some(rule => rule.kind === 'options-body' && attribute.name === 'options'
            || rule.kind === 'chart-table' && attribute.name === 'rows');
        let cursor = 0;
        for (const segment of segments) {
          if (segment.start > cursor) {
            tokens.push({ kind: 'string', range: { start: decoded.offsets[cursor], end: decoded.offsets[segment.start] } });
          }
          tokens.push({ kind: 'expression', range: { start: decoded.offsets[segment.start], end: decoded.offsets[segment.end] } });
          for (const reference of expressionIdentifiers(decoded.text, segment.innerStart, segment.innerEnd)) {
            if (rowScope && ITERATION_NAMES.has(reference.name)) continue;
            recordReference({
              ...reference,
              range: { start: decoded.offsets[reference.range.start], end: decoded.offsets[reference.range.end] },
              ...(rowScope && !reference.scope ? { scope: 'iteration' } : {}),
            });
          }
          cursor = segment.end;
        }
        if (cursor < decoded.text.length) {
          tokens.push({ kind: 'string', range: { start: decoded.offsets[cursor], end: attribute.valueRange.end } });
        }
        continue;
      }
      if ((bindAttribute || namedValue || mappedOutput) && validBindingName(rawValue)) {
        tokens.push({ kind: 'binding', range: sortedRange(attribute.valueRange) });
        addDeclaration(rawValue, attribute.valueRange, bindAttribute?.kind);
      } else if (attribute.valueRange.end > attribute.valueRange.start) {
        tokens.push({ kind: 'string', range: sortedRange(attribute.valueRange) });
      }
    }
    const close = closingTagOf(source, node, tag.end);
    if (close) tokens.push({ kind: 'tag', range: sortedRange(close.nameRange) });
  };

  const walk = (list: LocalNode[], parent?: string): void => {
    for (const node of list) {
      if ((node.type === 'component' || node.type === 'hostComponent') && node.name) visitComponent(node, parent);
      else if (node.type === 'interpolation') {
        tokens.push({ kind: 'expression', range: sortedRange(node.range) });
        const start = node.range.start + 2;
        const end = Math.max(start, node.range.end - 2);
        const raw = source.slice(start, end);
        if (functions) recordAuthorCall(functions, source, start, end);
        const tablePipes = raw.includes('\\|') && raw.trim().replace(/\\\|/g, '|') === node.value;
        for (const reference of expressionIdentifiers(source, start, end, tablePipes)) recordReference(reference);
      } else if (node.type === 'math' || node.type === 'inlineMath') {
        tokens.push({ kind: 'math', range: sortedRange(node.range) });
        if (hostComponents.find(component => component.name === parent)?.rules?.some(rule => rule.kind === 'inline-math-reads') && node.type === 'math') {
          const start = node.range.start + 2;
          try {
            for (const reference of localLatexReferences(source.slice(start, node.range.end - 2))) {
              const item = { name: reference.name, range: {
                start: start + reference.range.start, end: start + reference.range.end,
              } };
              recordReference(item);
              if (!macroBody) mathReferences.push(item);
            }
          } catch { /* Formula diagnostics come from the compiler. */ }
        }
      } else if (node.type === 'code' || node.type === 'inlineCode') {
        tokens.push({ kind: 'code', range: sortedRange(node.range) });
      } else if (node.type === 'comment') {
        tokens.push({ kind: 'comment', range: sortedRange(node.range) });
      }
      // Native HTML becomes div/heading/strong/etc. nodes. Recover only tags
      // represented by active nodes; code, comments and fallback stay opaque.
      if (!INACTIVE_NODE_TYPES.has(node.type) && source[node.range.start] === '<' && !visitedTags.has(node.range.start)) {
        const tag = readTagAt(source, node.range.start);
        if (tag && !tag.closing && (LOCAL_HTML_NAMES.has(tag.name.toLowerCase()) || HTML_TABLE_NAMES.has(tag.name.toLowerCase()))) {
          visitComponent({...node,name:tag.name}, parent);
        }
      }
      if (node.type !== 'fallback' && node.children) {
        const outer = macroBody;
        macroBody ||= node.type === 'component' && node.name === 'macro';
        walk(node.children, node.name);
        macroBody = outer;
      }
    }
  };
  walk(roots);
  for (const range of commentRanges(source, roots)) tokens.push({ kind: 'comment', range });

  // Tokens are lexical and must never overlap: attribute values split around
  // interpolation segments, and component tags contribute only names.
  tokens.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  const ordered: AuthorToken[] = [];
  for (const token of tokens) {
    if (token.range.end <= token.range.start) continue;
    const previous = ordered[ordered.length - 1];
    if (previous && token.range.start < previous.range.end) continue;
    ordered.push(token);
  }

  const byName = new Map<string, Map<string, SourceRange>>();
  for (const { name, range } of references) {
    if (!declarations.has(name)) continue;
    let ranges = byName.get(name);
    if (!ranges) byName.set(name, ranges = new Map());
    ranges.set(range.start + ':' + range.end, sortedRange(range));
  }
  const bindings: AuthorBinding[] = [];
  for (const [name, ranges] of declarations) {
    const ownReferences = [...(byName.get(name)?.values() ?? [])];
    ownReferences.sort((a, b) => a.start - b.start || a.end - b.end);
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    const binding: AuthorBinding = { name, declarations: ranges, references: ownReferences };
    const kind = ranges.length === 1 && declaredKinds?.get(name);
    if (kind) binding.declaredKind = kind;
    bindings.push(binding);
  }
  bindings.sort((a, b) => a.declarations[0].start - b.declarations[0].start || a.name.localeCompare(b.name));
  return { tokens: ordered, bindings, references, mathReferences };
}

/**
 * Analyze syntax, declarations/references and (by default) compiler diagnostics.
 * A supplied document must come from the same source and compile options;
 * stale-source documents are ignored. Editors with separate diagnostics may
 * omit their compilation via `diagnostics: false`.
 */
export function analyzeLocalSource(source: string, options?: LocalCompileOptions,
  settings: {document?: LocalDocument; diagnostics?: boolean} = {}): AuthorAnalysis {
  return analyzeAuthoredSource(source, options, settings);
}

/** Internal Worker path. Only the compiler can supply a matching pre-expansion tree. */
export function analyzeAuthoredSource(source: string, options: LocalCompileOptions | undefined,
  settings: {document?: LocalDocument; diagnostics?: boolean}, authored?: ParsedLocal): AuthorAnalysis {
  if (typeof source !== 'string') {
    return { tokens: [], bindings: [], diagnostics: [] };
  }
  const check = readLocalCompileOptions(options);
  if (!check.ok) {
    return { tokens: [], bindings: [], diagnostics: settings.diagnostics === false ? [] : compileDiagnostics(source, options) };
  }
  const supplied = settings.document?.source === source ? settings.document : undefined;
  const document = authored ?? (supplied && !supplied.versionDeclaration?.features?.includes('macros')
    ? supplied : parseLocal(source, options));
  const functions = check.documentExpressions && authorFunctions(check.documentExpressions);
  const data = buildAnalysisData(source, document.nodes, [...check.schemaByName.values()], document, functions);
  if (functions) {
    // Parse recovery reports only active openings. A raw search here would
    // accidentally turn fenced code, opaque containers or prose into calls.
    for (const diagnostic of 'diagnostics' in document ? document.diagnostics : []) {
      if (diagnostic.code !== 'local.interpolation') continue;
      const { start, end } = diagnostic.range;
      if (!source.startsWith('{{', start)) continue;
      const line = source.indexOf('\n', start);
      recordAuthorCall(functions, source, start + 2, line < 0 ? end : Math.min(end, line));
    }
    for (const fn of functions) fn.calls.sort((a, b) => a.range.start - b.range.start);
  }
  const macros = macroDefinitions(source, document.nodes);
  return {
    tokens: data.tokens,
    bindings: data.bindings,
    ...(functions ? { functions } : {}),
    diagnostics: settings.diagnostics === false ? [] : compileDiagnostics(source, options),
    ...(macros.length ? { macros } : {}),
    ...(document.themeRange && document.theme ? { theme: document.theme } : {}),
  };
}

interface PrefixAttribute extends RawAttribute {
  nameStart: number;
  nameEnd: number;
}

interface TagPrefix {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  inValue: boolean;
  currentAttribute?: PrefixAttribute;
  attrs: PrefixAttribute[];
  partialStart: number;
}

function readTagPrefix(source: string, tagStart: number, limit: number): TagPrefix | null {
  const match = /^<(\/?)([A-Za-z][A-Za-z0-9_-]*)/.exec(source.slice(tagStart, Math.min(source.length, limit + 1)));
  if (!match) return null;
  const closing = Boolean(match[1]);
  const name = match[2];
  const nameEnd = tagStart + match[0].length;
  const attrs: PrefixAttribute[] = [];
  let inValue = false;
  let currentAttribute: PrefixAttribute | undefined;
  let selfClosing = false;
  if (!closing) {
    let cursor = nameEnd;
    while (cursor < limit) {
      while (cursor < limit && isWhitespace(source[cursor])) cursor += 1;
      if (cursor >= limit) break;
      if (source[cursor] === '/') {
        selfClosing = true;
        cursor += 1;
        continue;
      }
      const attrMatch = /^[A-Za-z][A-Za-z0-9_-]*/.exec(source.slice(cursor, limit));
      if (!attrMatch) {
        cursor += 1;
        continue;
      }
      const attrName = attrMatch[0];
      const nameStart = cursor;
      cursor += attrName.length;
      const nameEndAttr = cursor;
      let lookahead = cursor;
      while (lookahead < limit && isWhitespace(source[lookahead])) lookahead += 1;
      if (source[lookahead] !== '=') {
        attrs.push({ name: attrName, nameStart, nameEnd: nameEndAttr, nameRange: { start: nameStart, end: nameEndAttr } });
        cursor = nameEndAttr;
        continue;
      }
      cursor = lookahead + 1;
      while (cursor < limit && isWhitespace(source[cursor])) cursor += 1;
      const quote = source[cursor];
      if (quote === '"' || quote === "'") {
        const quoteStart = cursor;
        const valueStart = cursor + 1;
        const close = quotedAttributeEnd(source, quote, valueStart, limit);
        if (close < 0) {
          const attribute: PrefixAttribute = {
            name: attrName,
            nameStart,
            nameEnd: nameEndAttr,
            nameRange: { start: nameStart, end: nameEndAttr },
            valueRange: { start: valueStart, end: limit },
            quoteStart,
            quoteEnd: limit,
          };
          attrs.push(attribute);
          currentAttribute = attribute;
          inValue = true;
          cursor = limit;
          break;
        }
        attrs.push({
          name: attrName,
          nameStart,
          nameEnd: nameEndAttr,
          nameRange: { start: nameStart, end: nameEndAttr },
          valueRange: { start: valueStart, end: close },
          quoteStart,
          quoteEnd: close,
        });
        cursor = close + 1;
        continue;
      }
      const valueStart = cursor;
      while (cursor < limit && !isWhitespace(source[cursor])) cursor += 1;
      attrs.push({
        name: attrName,
        nameStart,
        nameEnd: nameEndAttr,
        nameRange: { start: nameStart, end: nameEndAttr },
        valueRange: { start: valueStart, end: cursor },
        unquoted: true,
      });
    }
  }

  let partialStart = -1;
  if (!inValue) {
    let start = limit;
    while (start > nameEnd && /[A-Za-z0-9_-]/.test(source[start - 1])) start -= 1;
    if (start > nameEnd && isWhitespace(source[start - 1])) partialStart = start;
  }
  return { name, closing, selfClosing, inValue, currentAttribute, attrs, partialStart };
}

function findOpeningTagStart(source: string, offset: number, nodes: LocalNode[]): number {
  const starts: number[] = [];
  const collect = (list: LocalNode[]): void => {
    for (const node of list) {
      if (node.type === 'component') starts.push(node.range.start);
      if (node.type !== 'fallback' && node.children) collect(node.children);
    }
  };
  collect(nodes);
  starts.sort((a, b) => a - b);
  for (let index = starts.length - 1; index >= 0; index -= 1) {
    const start = starts[index];
    if (start >= offset) continue;
    const tag = readTagAt(source, start);
    if (tag && offset <= tag.end) return start;
    if (tag && tag.end < offset) break;
  }
  // An unfinished tag has no node. Walk back to the nearest unclosed `<`.
  let cursor = offset;
  while (cursor > 0) {
    const start = source.lastIndexOf('<', cursor - 1);
    if (start < 0) return -1;
    if (source[start - 1] === '\\') {
      cursor = start;
      continue;
    }
    const next = source[start + 1];
    if (next !== '/' && !isIdentifierStart(next)) {
      cursor = start;
      continue;
    }
    if (htmlTagEnd(source, start, offset, true) >= 0) {
      cursor = start;
      continue;
    }
    return start;
  }
  return -1;
}

function interpolationContext(source: string, offset: number): RawInterpolation | null {
  let from = offset;
  while (from > 0) {
    const open = source.lastIndexOf('{{', from - 1);
    if (open < 0) return null;
    if (source[open - 1] === '\\') {
      from = open;
      continue;
    }
    let quote = '';
    let cursor = open + 2;
    let close = -1;
    for (; cursor < source.length - 1; cursor += 1) {
      const character = source[cursor];
      if (quote) {
        if (character === '\\') cursor += 1;
        else if (character === quote) quote = '';
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '}' && source[cursor + 1] === '}') {
        close = cursor;
        break;
      }
    }
    if (close >= 0 && close + 2 <= offset) {
      from = open;
      continue;
    }
    return { start: open, end: close < 0 ? source.length : close + 2, innerStart: open + 2, innerEnd: close < 0 ? source.length : close };
  }
  return null;
}

function insideExpressionString(source: string, start: number, end: number): boolean {
  let quote = '';
  for (let index = start; index < end; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    }
  }
  return quote !== '';
}

function rangeInside(ranges: SourceRange[], offset: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle];
    if (offset < range.start) high = middle - 1;
    else if (offset >= range.end) low = middle + 1;
    else return true;
  }
  return false;
}

/** Extend a replacement range over an existing valid suffix, not arbitrary text. */
function completionRange(source: string, start: number, offset: number, label: string): SourceRange {
  const prefix = source.slice(start, offset);
  const rest = prefix && label.startsWith(prefix) ? label.slice(prefix.length) : '';
  const end = rest && source.startsWith(rest, offset) ? offset + rest.length : offset;
  return { start, end };
}

function bindingCompletions(source: string, offset: number, context: RawInterpolation, bindings: AuthorBinding[]): AuthorCompletion[] {
  if (insideExpressionString(source, context.innerStart, offset)) return [];
  let start = offset;
  while (start > context.innerStart && isIdentifierPart(source[start - 1])) start -= 1;
  if (source[start - 1] === '.') return [];
  const prefix = source.slice(start, offset);
  if (prefix && !isIdentifierStart(prefix[0])) return [];
  return bindings
    .filter((binding) => binding.name.startsWith(prefix))
    .map((binding) => ({
      label: binding.name,
      insertText: binding.name,
      range: completionRange(source, start, offset, binding.name),
      kind: 'binding' as const,
      detail: `${binding.declarations.length} declaration${binding.declarations.length === 1 ? '' : 's'}, ${binding.references.length} reference${binding.references.length === 1 ? '' : 's'}`,
    }));
}

function valueCompletions(source: string, offset: number, prefix: TagPrefix,
  hostComponents: readonly LocalComponentSchema[], textFonts: readonly string[] | undefined): AuthorCompletion[] {
  const attribute = prefix.currentAttribute;
  if (!attribute) return [];
  const prop = authoringProps(prefix.name, hostComponents)?.[attribute.name];
  if (!prop || prop.kind !== 'enum' || !prop.values) return [];
  const valueStart = attribute.valueRange?.start ?? offset;
  const valuePrefix = source.slice(valueStart, offset);
  const values = prefix.name === 'text' && attribute.name === 'font' && textFonts ? textFonts : prop.values;
  return values
    .filter((value) => value.startsWith(valuePrefix))
    .map((value) => ({
      label: value,
      insertText: value,
      range: completionRange(source, valueStart, offset, value),
      kind: 'value' as const,
      detail: `${attribute.name} value`,
    }));
}

function attributeCompletions(source: string, offset: number, prefix: TagPrefix,
  hostComponents: readonly LocalComponentSchema[]): AuthorCompletion[] {
  if (prefix.closing || prefix.inValue || prefix.partialStart < 0) return [];
  const component = hostComponents.find(item => item.name === prefix.name);
  if (!component) return [];
  const { props } = component;
  const partial = source.slice(prefix.partialStart, offset);
  if (partial && !/^[A-Za-z0-9_-]*$/.test(partial)) return [];
  const present = new Set(
    prefix.attrs
      .filter((attribute) => attribute.nameEnd < prefix.partialStart)
      .map((attribute) => attribute.name),
  );
  const authorable = { ...props };
  if (!['computed', 'const', 'external', 'dataset', 'validation', 'option', 'column', 'edge', 'step'].includes(prefix.name)
    && !Object.hasOwn(props, 'css')) {
    authorable.css = { kind: 'string', static: true };
  }
  if (prefix.name === 'counter' && !Object.hasOwn(props, 'action-id')) {
    authorable['action-id'] = { kind: 'string', static: true };
  }
  return Object.entries(authorable)
    .filter(([name]) => !present.has(name) && name.startsWith(partial))
    .map(([name, prop]) => ({
      label: name,
      insertText: name,
      range: completionRange(source, prefix.partialStart, offset, name),
      kind: 'attribute' as const,
      detail: requiresSourceAttribute(component, name, prop, present) ? `${prop.kind}, required` : prop.kind,
    }));
}

function tagCompletions(source: string, offset: number,
  hostComponents: readonly LocalComponentSchema[]): AuthorCompletion[] {
  const windowStart = Math.max(0, offset - 256);
  const slice = source.slice(windowStart, offset);
  const match = /<\/?([A-Za-z][A-Za-z0-9-]*)?$/.exec(slice);
  if (!match) return [];
  const start = windowStart + match.index;
  if (source[start] !== '<' || source[start - 1] === '\\') return [];
  const closing = source[start + 1] === '/';
  const nameStart = start + (closing ? 2 : 1);
  if (nameStart > offset) return [];
  const partial = match[1] ?? '';
  // All names and shapes come from the same registry snapshot as parsing.
  const hostNames = closing
    ? hostComponents.filter((component) => component.form !== 'leaf').map((component) => component.name)
    : hostComponents.map((component) => component.name);
  const authorNames = ['css', 'javascript'].filter(name => !hostComponents.some(component => component.name === name));
  return [...hostNames, ...authorNames]
    .filter((name) => name.startsWith(partial))
    .map((name) => ({
      label: name,
      insertText: !closing && authorNames.includes(name)
        && source[completionRange(source, nameStart, offset, name).end] !== '>'
        ? `${name}>\n\n</${name}>`
        : name,
      range: completionRange(source, nameStart, offset, name),
      kind: 'tag' as const,
      detail: closing ? 'closing tag' : authorNames.includes(name) ? 'document declaration' : 'component',
    }));
}

function macroUseCompletions(source: string, offset: number, prefix: TagPrefix,
  macros: readonly AuthorMacroDefinition[]): AuthorCompletion[] {
  if (prefix.inValue) {
    if (prefix.currentAttribute?.name !== 'macro') return [];
    const start = prefix.currentAttribute.valueRange?.start ?? offset;
    return macros.filter(macro => macro.name.startsWith(source.slice(start, offset))).map(macro => ({
      label: macro.name, insertText: macro.name, range: completionRange(source, start, offset, macro.name),
      kind: 'value', detail: [...macro.params, ...macro.outputs.map(name => 'bind-' + name)].join(', '),
    }));
  }
  if (prefix.closing || prefix.partialStart < 0) return [];
  const macroAttribute = prefix.attrs.find(attr => attr.name === 'macro' && attr.valueRange);
  const value = macroAttribute?.valueRange;
  const macro = value ? macros.find(item => item.name === decodedAttribute(source, value).text) : undefined;
  const present = new Set(prefix.attrs.filter(attr => attr.nameEnd < prefix.partialStart).map(attr => attr.name));
  const names = macro ? [...macro.params, ...macro.outputs.map(name => 'bind-' + name)] : ['macro'];
  return names.filter(name => !present.has(name) && name.startsWith(source.slice(prefix.partialStart, offset))).map(name => ({
    label: name, insertText: name, range: completionRange(source, prefix.partialStart, offset, name),
    kind: 'attribute', detail: name.startsWith('bind-') ? 'optional output' : 'required',
  }));
}

/**
 * Complete tags, schema attributes, enum values and declared binding names at
 * `offset`. Replacement ranges cover an already-typed valid suffix so applying
 * a suggestion never duplicates letters. Inactive regions yield no results.
 */
export function completeLocalSource(
  source: string, offset: number, options: LocalCompileOptions | undefined, settings: { includeFunctions: true },
): AuthorCompletionWithFunctions[];
export function completeLocalSource(source: string, offset: number, options?: LocalCompileOptions): AuthorCompletion[];
export function completeLocalSource(
  source: string,
  offset: number,
  options?: LocalCompileOptions,
  settings?: { includeFunctions: true },
): AuthorCompletionWithFunctions[] {
  if (typeof source !== 'string' || !Number.isFinite(offset)) return [];
  const check = readLocalCompileOptions(options);
  if (!check.ok) return [];
  const limit = Math.max(0, Math.min(source.length, Math.floor(offset)));
  const hostComponents = [...check.schemaByName.values()];
  const parsed = parseLocal(source, options);
  const macrosEnabled = parsed.versionDeclaration?.features?.includes('macros') && !['macro', 'use'].some(name => check.schemaByName.has(name));
  const macros = macrosEnabled ? macroDefinitions(source, parsed.nodes) : [];
  const inactive = [...collectInactive(parsed.nodes), ...commentRanges(source, parsed.nodes)].sort((a, b) => a.start - b.start);
  if (rangeInside(inactive, limit) || (limit === source.length && inactive.some(range => range.end === limit && range.start < limit))) return [];
  const definition = macros.find(macro => macro.bodyRange.start <= limit && limit < macro.bodyRange.end);
  const scope = definition ? parsed.nodes.find(node => node.range.start === definition.range.start)?.children ?? [] : parsed.nodes;
  const data = buildAnalysisData(source, scope, hostComponents);
  const bindings = definition
    ? [...data.bindings, ...definition.params.map(name => ({ name, declarations: [], references: [] }))]
    : data.bindings;

  // Recover the actual outer expression before consulting the editing
  // fallback. A literal "{{" in its string argument is never a new call.
  const active = data.tokens.find(t => t.kind === 'expression'
    && t.range.start + 2 <= limit && limit <= t.range.end - 2)?.range;
  const interpolation = active
    ? { ...active, innerStart: active.start + 2, innerEnd: active.end - 2 }
    : interpolationContext(source, limit);
  if (interpolation && !rangeInside(inactive, interpolation.start)) {
    if (!active) {
      const unclosed = parsed.diagnostics.find(d => d.code === 'local.interpolation'
        && d.range.start < interpolation.start && limit <= d.range.end
        && d.range.start > source.lastIndexOf('\n', limit - 1));
      if (unclosed && insideExpressionString(source, unclosed.range.start + 2, limit)) return [];
    }
    const tagStart = findOpeningTagStart(source, limit, parsed.nodes);
    let allowFunction = !!check.documentExpressions;
    if (tagStart >= 0) {
      const prefix = readTagPrefix(source, tagStart, limit);
      if (prefix?.inValue && prefix.currentAttribute) {
        const prop = authoringProps(prefix.name, hostComponents)?.[prefix.currentAttribute.name];
        if (prop?.static || (!prop && ['css', 'action-id'].includes(prefix.currentAttribute.name))) return [];
        const valueStart = prefix.currentAttribute.valueRange?.start;
        allowFunction = check.documentExpressions?.protocol === LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2
          && (prefix.name === 'const' || prefix.name === 'computed') && prefix.currentAttribute.name === 'value'
          && valueStart !== undefined && !source.slice(valueStart, interpolation.start).trim();
        if (valueStart !== undefined && source.slice(valueStart, limit).includes('&')) {
          const decoded = decodedAttribute(source, { start: interpolation.innerStart, end: limit });
          if (insideExpressionString(decoded.text, 0, decoded.text.length)) return [];
        }
      }
    }
    const items: AuthorCompletionWithFunctions[] = bindingCompletions(source, limit, interpolation, bindings);
    if (settings?.includeFunctions && allowFunction && check.documentExpressions) {
      let start = limit;
      while (start > interpolation.innerStart && isIdentifierPart(source[start - 1])) start--;
      const prefix = source.slice(start, limit);
      if (start >= interpolation.innerStart && !source.slice(interpolation.innerStart, start).trim()) {
        for (const fn of authorFunctions(check.documentExpressions)) {
          if (!fn.name.startsWith(prefix)) continue;
          const range = completionRange(source, start, limit, fn.name);
          const suffix = source.slice(range.end, interpolation.innerEnd);
          const existing = /^\s*\(/.test(suffix);
          if (active && !existing && suffix.trim()) continue;
          if (active && existing) {
            const expression = fn.name + suffix;
            const call = scanDocumentCall(expression);
            if (call?.close !== undefined && expression.slice(call.close + 1).trim()) continue;
          }
          items.push({
            label: fn.name, kind: 'function', range, detail: fn.signature,
            insertText: fn.name + (existing ? '' : '()'),
            ...(existing ? {} : { cursorOffset: fn.name.length + 1 }),
          });
        }
      }
    }
    return items;
  }

  const tagStart = findOpeningTagStart(source, limit, parsed.nodes);
  if (tagStart >= 0) {
    const prefix = readTagPrefix(source, tagStart, limit);
    if (prefix?.inValue) {
      if (macrosEnabled && prefix.name === 'use') return macroUseCompletions(source, limit, prefix, macros);
      const text = check.schemaByName.get('text');
      const font = text?.props.font;
      const textFonts = prefix.name === 'text' && font?.kind === 'enum'
        && check.componentByName.get('text')?.id === LOCAL_TEXT_COMPONENT_ID
        ? localTextFontChoices(activeLocalFontAliases(check.config, parsed.theme), font.values) : undefined;
      return valueCompletions(source, limit, prefix, hostComponents, textFonts);
    }
  }
  const tags = tagCompletions(source, limit, hostComponents);
  if (macrosEnabled) {
    const match = /<(\/?)([a-z-]*)$/.exec(source.slice(Math.max(0, limit - 256), limit));
    if (match && source[limit - match[0].length - 1] !== '\\') {
      const closing = match[1] === '/';
      const partial = match[2];
      const start = limit - partial.length;
      if ('macro'.startsWith(partial)) {
        tags.push({ label: 'macro', kind: 'tag', insertText: 'macro', range: completionRange(source, start, limit, 'macro') });
      }
      if (!closing && 'use'.startsWith(partial)) for (const macro of macros) {
        const replace = completionRange(source, start, limit, 'use');
        if (source[replace.end] === '>') continue;
        const args = macro.params.map(name => ' ' + name + '=""').join('');
        tags.push({
          label: 'use ' + macro.name, kind: 'tag', range: replace,
          insertText: 'use macro="' + macro.name + '"' + args + '>',
        });
      }
    }
  }
  if (tags.length > 0) return tags;
  if (tagStart >= 0) {
    const prefix = readTagPrefix(source, tagStart, limit);
    if (prefix) {
      if (macrosEnabled && prefix.name === 'use') return macroUseCompletions(source, limit, prefix, macros);
      return attributeCompletions(source, limit, prefix, hostComponents);
    }
  }
  return [];
}

function applyEdits(source: string, edits: { range: SourceRange; text: string }[]): string {
  let result = '';
  let cursor = 0;
  for (const edit of edits) {
    result += source.slice(cursor, edit.range.start) + edit.text;
    cursor = edit.range.end;
  }
  return result + source.slice(cursor);
}

/**
 * Rename a declared binding and every active reference. Literal attribute
 * text, Markdown text, strings inside expressions, code, display math, comments
 * and fallback regions are preserved. Plot parameters retain their computed
 * meaning. Invalid names, collisions and structural
 * parse failures are rejected.
 */
export function renameLocalBinding(
  source: string,
  oldName: string,
  newName: string,
  options?: LocalCompileOptions,
): AuthorRename {
  if (typeof source !== 'string' || typeof oldName !== 'string' || typeof newName !== 'string') {
    throw new Error('Rename requires string arguments.');
  }
  const check = readLocalCompileOptions(options);
  if (!check.ok) {
    throw new Error('Bindings cannot be renamed with invalid compile options.');
  }
  if (!validBindingName(newName)) {
    throw new Error(`"${newName}" is not a valid binding name. Use [A-Za-z_][A-Za-z0-9_]* and avoid reserved names.`);
  }
  const parsed = parseLocal(source, options);
  const data = buildAnalysisData(source, parsed.nodes, [...check.schemaByName.values()]);
  const binding = data.bindings.find((item) => item.name === oldName);
  if (!binding || binding.declarations.length === 0) {
    throw new Error(`Binding "${oldName}" is not declared in this document.`);
  }
  if (oldName === newName) return { source, edits: [] };
  if (check.documentExpressions?.functions.some(fn => fn.dependencies.some(dep => dep.name === oldName || dep.name === newName))) {
    throw new Error('A host function captures this binding. Update the host declaration before renaming it.');
  }
  if (data.bindings.some((item) => item.name === newName)) {
    throw new Error(`Binding "${newName}" already exists.`);
  }
  const unsafe = compileDiagnostics(source, options).some(
    (diagnostic) => diagnostic.severity === 'error' && UNSAFE_RENAME_CODES.has(diagnostic.code),
  );
  if (unsafe) {
    throw new Error('The document cannot be renamed safely while parse errors remain.');
  }
  if (data.references.some(reference => reference.name === oldName && reference.scope === 'unknown')) {
    throw new Error('The binding cannot be renamed safely while an expression has unresolved references.');
  }
  if (ITERATION_NAMES.has(newName)
    && data.references.some(reference => reference.name === oldName && reference.scope === 'iteration')) {
    throw new Error(`Binding "${newName}" would be shadowed by an iteration scope.`);
  }
  const seen = new Set<string>();
  const ranges: SourceRange[] = [];
  for (const range of [...binding.declarations, ...binding.references]) {
    const key = `${range.start}:${range.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push(sortedRange(range));
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const mathRanges = new Set(data.mathReferences.filter(item => item.name === oldName).map(item => `${item.range.start}:${item.range.end}`));
  const edits = ranges.map((range) => ({
    range: sortedRange(range),
    text: mathRanges.has(`${range.start}:${range.end}`) ? `\\mathrm{${newName}}` : newName,
  }));
  const renamed = applyEdits(source, edits);
  if (compileDocumentForAnalysis(source, options).ok && !compileDocumentForAnalysis(renamed, options).ok) {
    throw new Error('Rename could not preserve all binding references; the source was left unchanged.');
  }
  return { source: renamed, edits };
}

function formatOpeningTag(source: string, tag: RawTag): string {
  const name = source.slice(tag.nameRange.start, tag.nameRange.end);
  const attrs = tag.attrs.map((attribute) => {
    const attrName = source.slice(attribute.nameRange.start, attribute.nameRange.end);
    if (attribute.valueRange === undefined) return attrName;
    if (attribute.quoteStart !== undefined && attribute.quoteEnd !== undefined) {
      return `${attrName}=${source.slice(attribute.quoteStart, attribute.quoteEnd + 1)}`;
    }
    return attrName;
  });
  const head = attrs.length > 0 ? `<${name} ${attrs.join(' ')}` : `<${name}`;
  return tag.selfClosing ? `${head} />` : `${head}>`;
}

/**
 * Conservatively normalize whitespace inside recognized reactive tags:
 * single spaces between attributes, no spaces around `=`, no space before `>`,
 * canonical closing tags. Quotes, attribute order and values are untouched.
 * Markdown, newlines, indentation, code, math and fallback regions are not
 * modified. Any compile error leaves the document unchanged.
 */
export function formatLocalSource(source: string, options?: LocalCompileOptions): string {
  if (typeof source !== 'string') return source;
  if (!validAuthoringOptions(options)) return source;
  let compiled: ReturnType<typeof compileDocumentForAnalysis>;
  try {
    compiled = compileDocumentForAnalysis(source, options);
  } catch {
    return source;
  }
  if (compiled.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return source;
  const parsed = parseLocal(source, options);
  const edits: { start: number; end: number; text: string }[] = [];

  const visit = (nodes: LocalNode[]): void => {
    for (const node of nodes) {
      if ((node.type === 'component' || node.type === 'hostComponent') && node.name) {
        const tag = readTagAt(source, node.range.start);
        if (tag && !tag.closing && !/[\r\n]/.test(source.slice(tag.start, tag.end))) {
          const text = formatOpeningTag(source, tag);
          if (text !== source.slice(tag.start, tag.end)) {
            edits.push({ start: tag.start, end: tag.end, text });
          }
        }
        if (tag) {
          const close = closingTagOf(source, node, tag.end);
          if (close && !/[\r\n]/.test(source.slice(close.start, close.end))) {
            const name = source.slice(close.nameRange.start, close.nameRange.end);
            const text = `</${name}>`;
            if (text !== source.slice(close.start, close.end)) {
              edits.push({ start: close.start, end: close.end, text });
            }
          }
        }
      }
      if (node.type !== 'fallback' && node.children) visit(node.children);
    }
  };
  visit(parsed.nodes);

  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let result = '';
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    result += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + source.slice(cursor);
}

import type { LocalNode } from '../types';

/** Offset-only Markdown nodes consumed by the existing semantic transform. */
interface FastNode {
  type: string;
  position: {start: {offset: number}; end: {offset: number}};
  children?: FastNode[];
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  checked?: null;
  align?: ('left' | 'right' | 'center' | null)[];
}
interface Line {from: number; to: number; text: string}
interface Cell {from: number; to: number; left: number; right: number}
const itemMarker = /^([-+*]|\d{1,9}[.)]) /;
const atxHeading = /^(#{1,6}) (?=[^ #])[^#]+$/;

/**
 * A fully validated scan of the simple Markdown subset. `nodeCount` and the
 * overflow ranges are exact, not estimates: `emit` creates the final
 * `LocalNode`s in the same children-first order as the remark transform, so a
 * caller can enforce its cumulative budget without an intermediate tree.
 */
export interface FastMarkdownPlan {
  /** A complete top-level fence whose entire range shields ReactiveMD syntax. */
  readonly fencedCode?: true;
  /** Advisory shielding scan; never materialize this plan as document nodes. */
  readonly shieldOnly?:boolean;
  /** Exact number of `LocalNode` constructions, excluding the root. */
  readonly nodeCount: number;
  /** Number of top-level nodes. */
  readonly blockCount: number;
  /** Exact scanned text this plan was validated against. */
  readonly source: string;
  /**
   * Inline plans discovered while validating this block, keyed by exact inline
   * text. A caller that recompiles a structurally similar block can hand this
   * map back as an `InlinePlanLookup` so unchanged rows/items never have to be
   * rescanned. Values may be `undefined` (a cached rejection).
   */
  readonly rows: ReadonlyMap<string, InlinePlan | undefined>;
  /**
   * Range of the `(remaining + 1)`-th node in transform order, or `undefined`
   * when the plan does not construct that many nodes. Never creates nodes.
   */
  overflowAt(remaining: number): {start: number; end: number} | undefined;
  /**
   * Build the final nodes children-first. Validation already succeeded when a
   * plan exists, so `create` is never called for an ambiguous document.
   */
  emit(create: (type: string, start: number, end: number, extra?: Partial<LocalNode>) => LocalNode): LocalNode[];
}

const fenceOpen = /^(`{3,}|~{3,})[ \t]*([A-Za-z0-9_+.#-]+)?[ \t]*(?:\r\n|\r|\n)/;
const fenceClose = /(?:\r\n|\r|\n)(`{3,}|~{3,})$/;
const emptyFenceClose = /^(`{3,}|~{3,})$/;
const noRows: ReadonlyMap<string, InlinePlan | undefined> = new Map();

/** Plan an unindented, closed fence with a plain language name. */
export function planFencedMarkdown(source: string): FastMarkdownPlan | undefined {
  const open = fenceOpen.exec(source);
  if (!open || source.includes('\0')) return;
  const body = source.slice(open[0].length);
  const close = emptyFenceClose.exec(body) ?? fenceClose.exec(body);
  if (!close || close[1][0] !== open[1][0] || close[1].length < open[1].length) return;
  const value = body.slice(0, close.index);
  // An earlier closer would make this candidate span more than one block.
  const earlierClose = open[1][0] === '`' ? /(?:^|[\r\n]) {0,3}(`+)[ \t]*(?=[\r\n]|$)/g
    : /(?:^|[\r\n]) {0,3}(~+)[ \t]*(?=[\r\n]|$)/g;
  for (const match of value.matchAll(earlierClose)) if (match[1].length >= open[1].length) return;
  const range = { start: 0, end: source.length };
  const extra = { value, lang: open[2] ?? null };
  return {
    source, fencedCode: true, nodeCount: 1, blockCount: 1, rows: noRows,
    overflowAt: remaining => remaining === 0 ? range : undefined,
    emit: create => [create('code', 0, source.length, extra as Partial<LocalNode>)],
  };
}

/** Node properties the simple subset can produce, in construction order. */
interface NodeExtra<N> {
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  checked?: null;
  align?: ('left' | 'right' | 'center' | null)[];
  children?: N[];
}
type ScanCreate<N> = (type: string, from: number, to: number, extra: NodeExtra<N>) => N;

/** One validated inline token; offsets are relative to the scanned text. */
export interface InlineTextToken {
  readonly type: 'text';
  readonly from: number;
  readonly to: number;
  readonly value: string;
}
export interface InlineStrongToken {
  readonly type: 'strong';
  readonly from: number;
  readonly to: number;
  /** Inner text value; the inner range is `[from + 2, to - 2)`. */
  readonly value: string;
}
export interface InlineOpaqueToken {readonly type:'opaque';readonly from:number;readonly to:number;readonly value:string}
interface InlineCodeToken {readonly type:'inlineCode';readonly from:number;readonly to:number;readonly value:string}
export type InlineToken = InlineTextToken | InlineStrongToken | InlineOpaqueToken | InlineCodeToken;
/** Only parser-created interpolation placeholders may bypass Markdown syntax. */
export interface FastMarkdownContext {
  /** Parser-owned same-line interpolation masking for the advisory first pass. */
  readonly shield?: (text:string,offset:number)=>string|undefined;
  readonly allowBraces?:boolean;
  readonly offset?:number;
  readonly placeholders?:ReadonlyMap<number,{readonly end:number;readonly marker:string}>;
}
const opaquePattern=/!\[(\ue000[0-9]+\ue001)\]\(rmd-internal:placeholder\)/g;
// Single delimiters, exact value, and no delimiter that GFM's table scanner
// could split first. Other code-spans use the general parser.
const inlineCodePattern = /(?<![`\\])`([^\s`|\0](?:[^`|\r\n\0]*[^\s`|\0])?)`(?!`)/g;
/** Read-only inline plan. `undefined` means the text is outside the subset. */
export type InlinePlan = readonly InlineToken[];

/**
 * Row-level inline plans carried by a previous compile. Used in preference to
 * the bounded global LRU so a sequence of edits over a large list/table never
 * has to re-scan unchanged rows (and cannot thrash the LRU).
 */
export type InlinePlanLookup = ReadonlyMap<string, InlinePlan | undefined>;

/** Distinguishes a cached rejection from a cache miss. */
export type CacheLookup<T> =
  | { readonly hit: true; readonly value: T | undefined }
  | { readonly hit: false };

/**
 * Optional session cache used by the parser. Only read-only scan results are
 * stored; implementations must bound their entry count.
 */
export interface FastMarkdownCache {
  readPlan(text: string): CacheLookup<FastMarkdownPlan>;
  writePlan(text: string, value: FastMarkdownPlan | undefined): void;
  readInline(text: string): CacheLookup<InlinePlan>;
  writeInline(text: string, value: InlinePlan | undefined): void;
  /** Called when an inline plan was served from this cache. */
  noteInlineReuse?(kind: 'row' | 'item'): void;
  /** Called when a non-rejected fast plan was served from this cache. */
  notePlanReuse?(): void;
}

type InlineLookup = (from: number, to: number, kind?: 'row' | 'item') => InlinePlan | undefined;

/**
 * Reject the whole document before any node is built. Lines keep their exact
 * UTF-16 offsets; CR, LF and CRLF all terminate a line without normalization.
 */
function readLines(source: string, context?:FastMarkdownContext): Line[] | undefined {
  let checked=context?.placeholders?source.replace(opaquePattern,(match,marker,at)=>{
    const slot=context.placeholders!.get(at+(context.offset??0));
    return slot&&slot.marker===marker&&slot.end===at+(context.offset??0)+match.length?'x'.repeat(match.length):match;
  }):source;
  if (checked.includes('`')) checked = checked.replace(inlineCodePattern, span => 'x'.repeat(span.length));
  if (source.includes(String.fromCharCode(0xfeff))
    || /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f\\`_\[\]<>!~&$@]/.test(checked)
    || (!context?.allowBraces&&/[{}]/.test(source))
    || checked.includes('://') || /www\./i.test(checked)) return;
  const lines: Line[] = [];
  for (let from = 0; from < source.length;) {
    let to = from;
    while (to < source.length && source[to] !== '\r' && source[to] !== '\n') to++;
    const text = source.slice(from, to);
    // Keep whitespace normalization and hard-break handling in remark.
    if (text.startsWith(' ') || text.endsWith(' ')
      || (text.includes('#') && !atxHeading.test(text))) return;
    lines.push({from, to, text});
    from = source[to] === '\r' && source[to + 1] === '\n' ? to + 2 : to + 1;
  }
  return lines;
}

/**
 * Pure inline scan shared by validation, counting and emission. The result
 * depends only on the text itself, so `LocalParseSession` can reuse it when
 * one row or item in a table/list changes.
 */
function computeInlinePlan(text: string, opaque=false): InlinePlan | undefined {
  const tokens: InlineToken[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let open = cursor;
    while (open < text.length && text[open] !== '*' && text[open] !== '`' && !(opaque&&text[open]==='!')) open++;
    if (open === text.length) {
      tokens.push({type: 'text', from: cursor, to: text.length, value: text.slice(cursor)});
      break;
    }
    if(opaque&&text[open]==='!'){
      opaquePattern.lastIndex=open;
      const match=opaquePattern.exec(text);
      if(!match||match.index!==open)return;
      if(open>cursor)tokens.push({type:'text',from:cursor,to:open,value:text.slice(cursor,open)});
      tokens.push({type:'opaque',from:open,to:open+match[0].length,value:match[1]});
      cursor=open+match[0].length;continue;
    }
    if (text[open] === '`') {
      inlineCodePattern.lastIndex = open;
      const match = inlineCodePattern.exec(text);
      if (!match || match.index !== open) return;
      if (open > cursor) tokens.push({ type: 'text', from: cursor, to: open, value: text.slice(cursor, open) });
      cursor = open + match[0].length;
      tokens.push({ type: 'inlineCode', from: open, to: cursor, value: match[1] });
      continue;
    }
    if (text.slice(open, open + 2) !== '**' || (open > 0 && text[open - 1] !== ' ')) return;
    let close = open + 2;
    while (close < text.length && text[close] !== '*') close++;
    if (close + 2 > text.length || text.slice(close, close + 2) !== '**'
      || (close + 2 < text.length && !/[ .,;:?)\-]/.test(text[close + 2]))) return;
    const value = text.slice(open + 2, close);
    if (!/^[\p{L}\p{N}](?:[\p{L}\p{N} .,:;()/-]*[\p{L}\p{N}])?$/u.test(value)) return;
    if (open > cursor) tokens.push({type: 'text', from: cursor, to: open, value: text.slice(cursor, open)});
    tokens.push({type: 'strong', from: open, to: close + 2, value});
    cursor = close + 2;
  }
  return tokens;
}

/** Materialize one inline plan through the caller's node factory. */
function inlineNodes<N>(
  from: number,
  to: number,
  kind: 'row' | 'item' | undefined,
  build: ScanCreate<N>,
  lookup: InlineLookup,
): N[] | undefined {
  const plan = lookup(from, to, kind);
  if (plan === undefined) return;
  const result: N[] = [];
  for (const token of plan) {
    if (token.type === 'text' || token.type === 'inlineCode') {
      result.push(build(token.type, from + token.from, from + token.to, {value: token.value}));
    } else if(token.type==='opaque'){
      result.push(build('rmdOpaque',from+token.from,from+token.to,{value:token.value}));
    } else {
      const inner = build('text', from + token.from + 2, from + token.to - 2, {value: token.value});
      result.push(build('strong', from + token.from, from + token.to, {children: [inner]}));
    }
  }
  return result;
}

/**
 * Linear scanner for flat, single-line list items, rectangular pipe tables and
 * single-line prose paragraphs. Only plain text and unambiguous,
 * space-delimited **strong** spans are accepted.
 *
 * The same traversal serves validation (a count-only builder), exact overflow
 * lookup and final emission. No node object is created until the caller's
 * builder asks for one, and anything outside the subset returns `undefined`,
 * reserving remark for its reference resolution, escaping, nesting and
 * container precedence rules.
 */
function scan<N>(source: string, lines: readonly Line[], build: ScanCreate<N>, inlinePlan: InlineLookup): N[] | undefined {
  function inline(from: number, to: number, kind?: 'row' | 'item'): N[] | undefined {
    return inlineNodes(from, to, kind, build, inlinePlan);
  }
  function prose(from: number, to: number, kind?: 'row' | 'item'): N | undefined {
    const text = source.slice(from, to);
    // A bare ordered marker (`1.`, `2)`) is an empty list item in remark.
    if (!text || /^[ >+=-]/.test(text) || itemMarker.test(text) || /^\d{1,9}[.)]$/.test(text) || text.includes('|')) return;
    // Standalone lexical blocks may remove their paragraph wrapper. Leave that
    // decision to the normal transform; list interpolation paragraphs are safe.
    if(!kind&&text.startsWith('!['))return;
    const children = inline(from, to, kind);
    if (children === undefined) return;
    return build('paragraph', from, to, {children});
  }
  function cells(line: Line): Cell[] | undefined {
    if (!line.text.startsWith('|') || !line.text.endsWith('|') || line.text.length < 2) return;
    const result: Cell[] = [];
    let left = line.from;
    for (let right = left + 1; right < line.to; right++) {
      if (source[right] !== '|') continue;
      let from = left + 1, to = right;
      while (source[from] === ' ' && from < to) from++;
      while (source[to - 1] === ' ' && to > from) to--;
      result.push({from, to, left, right}); left = right;
    }
    return result;
  }
  function row(line: Line, parts: Cell[]): N | undefined {
    const children: N[] = [];
    for (let i = 0; i < parts.length; i++) {
      const cell = parts[i], content = inline(cell.from, cell.to, 'row');
      if (content === undefined) return;
      children.push(build('tableCell', cell.left, i === parts.length - 1 ? line.to : cell.right, {children: content}));
    }
    return build('tableRow', line.from, line.to, {children});
  }
  const children: N[] = [];
  for (let i = 0; i < lines.length;) {
    const first = lines[i];
    if (!first.text) {i++; continue;}
    const heading = first.text[0] === '#' ? atxHeading.exec(first.text) : null;
    const marker = heading ? null : itemMarker.exec(first.text);
    if (heading) {
      const content = inline(first.from + heading[1].length + 1, first.to);
      if (content === undefined) return;
      children.push(build('heading', first.from, first.to, {depth: heading[1].length, children: content}));
      i++;
    } else if (marker) {
      const items: N[] = [];
      const ordered = marker[1].length > 1;
      const style = ordered ? marker[1].at(-1) : marker[1];
      while (i < lines.length) {
        const line = lines[i], next = itemMarker.exec(line.text);
        if (!next || (ordered ? next[1].length === 1 || next[1].at(-1) !== style : next[1] !== style)) break;
        const paragraph = prose(line.from + next[0].length, line.to, 'item');
        if (paragraph === undefined) return;
        items.push(build('listItem', line.from, line.to, {checked: null, children: [paragraph]})); i++;
      }
      // A blank between like lists produces a single loose list in CommonMark.
      let following = i;
      while (following < lines.length && !lines[following].text) following++;
      if (following < lines.length && itemMarker.test(lines[following].text)) return;
      children.push(build('list', first.from, lines[i-1].to, {
        ordered, start: ordered ? parseInt(marker[1], 10) : null, children: items,
      }));
    } else if (first.text.startsWith('|')) {
      const header = cells(first), delimiter = lines[i + 1] && cells(lines[i + 1]);
      if (!header?.length || !delimiter || header.length !== delimiter.length) return;
      const align: NonNullable<FastNode['align']> = [];
      for (const cell of delimiter) {
        const text = source.slice(cell.from, cell.to);
        if (!/^:?-+:?$/.test(text)) return;
        align.push(text.startsWith(':') ? text.endsWith(':') ? 'center' : 'left' : text.endsWith(':') ? 'right' : null);
      }
      const head = row(first, header);
      if (head === undefined) return;
      const rows = [head]; i += 2;
      while (i < lines.length && lines[i].text.startsWith('|')) {
        const parts = cells(lines[i]);
        if (!parts || parts.length !== header.length) return;
        const next = row(lines[i], parts);
        if (next === undefined) return;
        rows.push(next); i++;
      }
      children.push(build('table', first.from, lines[i-1].to, {align, children: rows}));
    } else {
      const paragraph = prose(first.from, first.to);
      if (paragraph === undefined) return;
      children.push(paragraph); i++;
    }
    if (i < lines.length && lines[i].text) return;
  }
  return children;
}

function uncachedInline(source: string): InlineLookup {
  return (from, to) => computeInlinePlan(source.slice(from, to));
}

/**
 * Build one validated plan, reusing inline plans from the session. A local map
 * prevents the counting and emission passes from double-counting a session hit
 * while still letting a changed block reuse unchanged rows/items.
 */
function buildPlan(source: string, cache?: FastMarkdownCache, rowPlans?: InlinePlanLookup, context?:FastMarkdownContext, validatedLines?:Line[]): FastMarkdownPlan | undefined {
  const lines = validatedLines??readLines(source,context);
  if (lines === undefined) return;
  const local = new Map<string, InlinePlan | undefined>();
  const inlinePlan: InlineLookup = (from, to, kind) => {
    const text = source.slice(from, to);
    if (local.has(text)) return local.get(text);
    // A previous revision's per-row plan is exact for the same text and works
    // regardless of row order, so it is checked before the bounded LRU. This
    // is what keeps a 1000-row sequential scan from evicting its own working
    // set on every edit.
    if (rowPlans?.has(text)) {
      const plan = rowPlans.get(text);
      local.set(text, plan);
      if (kind && plan !== undefined) cache?.noteInlineReuse?.(kind);
      return plan;
    }
    if (cache) {
      const cached = cache.readInline(context?.placeholders?'\0opaque\0'+text:text);
      if (cached.hit) {
        if (kind && cached.value !== undefined) cache.noteInlineReuse?.(kind);
        local.set(text, cached.value);
        return cached.value;
      }
    }
    const plan = computeInlinePlan(text,!!context?.placeholders);
    local.set(text, plan);
    cache?.writeInline(context?.placeholders?'\0opaque\0'+text:text, plan);
    return plan;
  };
  let nodeCount = 0;
  const blocks = scan<null>(source, lines, type => { if(type!=='rmdOpaque')nodeCount += 1; return null; }, inlinePlan);
  if (blocks === undefined) return;
  const blockCount = blocks.length;
  return {
    nodeCount,
    blockCount,
    source,
    rows: local,
    overflowAt(remaining: number): {start: number; end: number} | undefined {
      // Looking for `remaining + 1` (one-based) is the first construction that
      // a cumulative budget of `remaining` would reject.
      const target = remaining + 1;
      if (!Number.isSafeInteger(target) || target < 1 || target > nodeCount) return;
      let index = 0;
      let found: {start: number; end: number} | undefined;
      const stop = {};
      try {
        scan<null>(source, lines, (_type, start, end) => {
          if(_type==='rmdOpaque')return null;
          index += 1;
          if (index === target) {found = {start, end}; throw stop;}
          return null;
        }, inlinePlan);
      } catch (cause) {if(cause !== stop)throw cause;}
      return found;
    },
    emit(create: (type: string, start: number, end: number, extra?: Partial<LocalNode>) => LocalNode): LocalNode[] {
      // The input was validated above, so this pass cannot reject. Children are
      // built before their parent, matching the remark transform's ordering.
      const nodes = scan<LocalNode>(source, lines, (type, start, end, extra) =>
        create(type, start, end, extra as unknown as Partial<LocalNode>), inlinePlan);
      if (nodes === undefined) throw new Error('Fast Markdown plan became invalid during emission.');
      return nodes;
    },
  };
}

/**
 * Legacy offset-only scanner. Its entry restriction is unchanged: inputs
 * without a pipe or a list marker stay with remark. New production callers
 * should use `planFastMarkdown`, which also accepts single-line prose.
 */
export function parseFastMarkdown(source: string): FastNode | undefined {
  if (!source.includes('|') && !itemMarker.test(source) && !/[\r\n](?:[-+*]|\d{1,9}[.)]) /.test(source)) return;
  const lines = readLines(source);
  if (lines === undefined) return;
  const make = (type: string, from: number, to: number, extra: Partial<FastNode> = {}): FastNode =>
    ({type, position: {start: {offset: from}, end: {offset: to}}, ...extra});
  const children = scan<FastNode>(source, lines, (type, from, to, extra) => make(type, from, to, extra), uncachedInline(source));
  if (children === undefined) return;
  return make('root', 0, source.length, {children});
}

/**
 * Validate the whole input before exposing a plan. The counting pass uses
 * placeholder values, so no `LocalNode` and no identifier/budget state exists
 * until `emit` runs. Prose-only inputs are accepted here; the legacy entry
 * restriction above applies only to `parseFastMarkdown`.
 *
 * When a session cache is supplied, identical block text reuses the complete
 * plan (and, on a plan miss, identical rows/items reuse their inline plans).
 * `rowPlans` is an additional, caller-owned hint from the previous revision;
 * it is consulted before the bounded cache so large row blocks cannot thrash
 * it. Inline plans are pure functions of their text, so this never changes
 * validation, emission order or node counts.
 */
export function planFastMarkdown(
  source: string,
  cache?: FastMarkdownCache,
  rowPlans?: InlinePlanLookup,
  context?:FastMarkdownContext,
): FastMarkdownPlan | undefined {
  // Validate every opaque span against this parse, even when its textual plan
  // is cached. A previous parse's trust must never authorize a forged image.
  const lines=context?.placeholders?readLines(source,context):undefined;
  if(context?.placeholders&&!lines)return;
  const key=context?'\0'+(context.allowBraces?'braces':'')+(context.placeholders?'opaque':'')+'\0'+source:source;
  if (cache) {
    const cached = cache.readPlan(key);
    if (cached.hit) {
      if (cached.value !== undefined) cache.notePlanReuse?.();
      return cached.value;
    }
  }
  const plan = buildPlan(source, cache, rowPlans, context, lines);
  cache?.writePlan(key, plan);
  return plan;
}

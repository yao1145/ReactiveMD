import { GFM, parser as lezerParser } from '@lezer/markdown';
import type { Candidate, MarkdownStructure } from './markdown-blocks';
import remarkGfm from 'remark-gfm';
import { html as nativeHtml } from 'parse5';
import { decodeLocalHtmlAttribute, decodeLocalHtmlEntities } from '../html/html-entities';
import { readHtmlTable } from '../html/html-table';
import { recoverLocalHtml } from '../html/html-recovery';
import type { LocalParserCapabilities } from './parser-capabilities';

/**
 * Optional block-planning strategy based on `@lezer/markdown`.
 *
 * The compiler treats this as advisory: it only proposes top-level block
 * boundaries that the fast planner then re-validates. Assemblies that omit the
 * strategy still compile correctly; they parse the general document as one
 * block instead of splitting it.
 */
/**
 * The planner reads only block structure: top-level ranges, container depth
 * and code ranges. CommonMark resolves blocks before any inline content, so
 * removing the inline parsers leaves those facts unchanged while Lezer stops
 * tokenizing every paragraph, heading and table cell. Unknown names are
 * ignored by `configure`, so a Lezer upgrade cannot break this list.
 */
const INLINE_PARSERS = [
  'Escape', 'Entity', 'InlineCode', 'HTMLTag', 'Emphasis', 'Strikethrough',
  'HardBreak', 'Link', 'Image', 'Autolink', 'LinkEnd',
];
const lezer = lezerParser.configure([GFM, { remove: INLINE_PARSERS }]);

/**
 * LF-only view of `source` for Lezer. `restore` maps a view offset back to the
 * source: an offset at a line break lands on the CR of its CRLF, so a block
 * that ends at the line break never includes the CR.
 */
function lfView(source: string): { text: string; restore(offset: number): number } {
  if (!source.includes('\r')) return { text: source, restore: offset => offset };
  // View offsets of the LF that each dropped CR preceded, in order.
  const dropped: number[] = [];
  const text = source.replace(/\r\n?/g, (ending, at: number) => {
    if (ending.length === 1) return '\n';
    dropped.push(at - dropped.length);
    return '\n';
  });
  const restore = (offset: number): number => {
    // Count dropped CRs whose LF lies strictly before `offset`.
    let low = 0, high = dropped.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (dropped[middle] < offset) low = middle + 1; else high = middle;
    }
    return offset + low;
  };
  return { text, restore };
}

/** Lezer is advisory only: its top-level nodes seed candidate ranges. */
export function scanMarkdownStructure(source: string): MarkdownStructure {
  let parsed: any;
  let view: ReturnType<typeof lfView>;
  try {
    // Lezer's line reader is LF-oriented: it keeps the CR of a CRLF as line
    // content, so a CRLF blank line is not blank and an HTML block or list
    // runs to the end of the document. Its advisory view drops the CR of each
    // CRLF and turns an isolated CR into LF; `restore` maps offsets back.
    view = lfView(source);
    parsed = lezer.parse(view.text);
  } catch {
    return { candidates: [], maxDepth: 0, codeRanges: [] };
  }
  const result: Candidate[] = [];
  for (let node = parsed.topNode.firstChild; node; node = node.nextSibling) {
    result.push({ from: view.restore(node.from), to: view.restore(node.to), type: node.type.name });
  }
  let depth = 0, maxDepth = 0;
  const codeRanges: { start: number; end: number }[] = [];
  const containers = new Set(['Blockquote', 'BulletList', 'OrderedList']);
  parsed.iterate({
    enter(node: any) {
      if (containers.has(node.name)) { depth++; maxDepth = Math.max(maxDepth, depth); }
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') codeRanges.push({ start: view.restore(node.from), end: view.restore(node.to) });
    },
    leave(node: any) { if (containers.has(node.name)) depth--; },
  });
  return { candidates: result, maxDepth, codeRanges };
}

/**
 * Parser abilities of the full experience: GFM syntax, native HTML support,
 * isolated HTML repair and Lezer-assisted block planning. The minimal compiler
 * never imports this module.
 */
export const STANDARD_PARSER_CAPABILITIES: LocalParserCapabilities = Object.freeze({
  markdownPlugins: Object.freeze([remarkGfm]),
  html: Object.freeze({
    nativeTagNames: new Set<string>(Object.values(nativeHtml.TAG_NAMES)),
    decodeEntities: (value: string) => decodeLocalHtmlEntities(value, true),
    decodeAttribute: decodeLocalHtmlAttribute,
    readTable: readHtmlTable,
    recoverFragment: recoverLocalHtml,
  }),
  markdownStructure: scanMarkdownStructure,
});

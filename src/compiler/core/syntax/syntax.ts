import { markStaticBlock } from '../../../local/compilation/static-block-identity';
import type { LocalNode } from '../../../local/types';
import { sequenceItems, type Sequence } from './sequence';

/** Body rows use line-relative ranges and keep their line endings in their widths. */
export interface GreenTableBody {
  readonly from: number;
  readonly columns: number;
  readonly rows: Sequence<GreenBlock>;
  readonly syntaxNodes: number;
  readonly lexicalRows: number;
}

/** Positions are relative to the containing checkpoint span. */
export interface GreenNode extends Omit<Readonly<LocalNode>, 'id' | 'range' | 'children' | 'attrs' | 'align' | 'lang' | 'start'> {
  readonly from: number;
  readonly to: number;
  readonly children?: readonly GreenNode[];
  readonly tableBody?: GreenTableBody;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly align?: Readonly<NonNullable<LocalNode['align']>>;
  /** ReactiveMD nodes reserve their legacy IDs before their enclosing Markdown. */
  readonly lexical?: true;
  /** A leaf produced directly from a single-line component tag. */
  readonly componentLeaf?: true;
  /** Reserve the body paragraph ID before unwrapping it for an inline component. */
  readonly discardedParagraph?: boolean;
  readonly lang?: string | null;
  readonly start?: number | null;
}

/** One complete top-level block or trivia line. The width includes its line ending. */
export interface GreenBlock {
  readonly width: number;
  readonly node?: GreenNode;
  readonly syntaxNodes: number;
  readonly hasLexical: boolean;
  readonly hasSemantics: boolean;
  readonly hasAuthorOrDeclarations: boolean;
}

export function shiftNodes(nodes: readonly GreenNode[], delta: number): readonly GreenNode[] {
  if (!delta) return nodes;
  return nodes.map(node => ({
    ...node,
    from: node.from + delta,
    to: node.to + delta,
    ...(node.children ? { children: shiftNodes(node.children, delta) } : {}),
    ...(node.tableBody ? { tableBody: { ...node.tableBody, from: node.tableBody.from + delta } } : {}),
  }));
}

const staticMarkdown = new Set([
  'heading', 'paragraph', 'text', 'emphasis', 'strong', 'delete',
  'inlineCode', 'code', 'blockquote', 'break', 'thematicBreak', 'list', 'listItem',
]);

export function syntaxFacts(node: GreenNode): Omit<GreenBlock, 'width' | 'node'> {
  let syntaxNodes = 0;
  let hasLexical = false;
  let hasSemantics = false;
  let hasAuthorOrDeclarations = false;
  const pending = [node];
  while (pending.length) {
    const current = pending.pop()!;
    syntaxNodes += current.discardedParagraph ? 2 : 1;
    hasLexical ||= isLexical(current);
    if (current.tableBody) {
      syntaxNodes += current.tableBody.syntaxNodes;
      hasLexical ||= current.tableBody.lexicalRows > 0;
    }
    hasSemantics ||= !staticMarkdown.has(current.type) || current.attrs !== undefined
      || (current.type === 'code' && current.lang?.trim().toLowerCase() === 'reactive-md');
    hasAuthorOrDeclarations ||= current.type === 'authorCss' || current.type === 'authorJavaScript' || current.type === 'extendedHtmlRaw'
      || ((current.type === 'component' || current.type === 'hostComponent') && current.attrs !== undefined
        && (Object.hasOwn(current.attrs, 'css') || Object.hasOwn(current.attrs, 'action-id')))
      || (current.type === 'component' && (current.name === 'computed' || current.name === 'const'
        || current.name === 'external' || current.name === 'dataset'));
    for (const child of current.children ?? []) pending.push(child);
  }
  return { syntaxNodes, hasLexical, hasSemantics, hasAuthorOrDeclarations };
}

function isLexical(node: GreenNode): boolean {
  return node.lexical === true || node.type === 'interpolation' || node.type === 'inlineMath' || node.type === 'math';
}

export interface CheckpointNodeFacts {
  hasElse: boolean;
  hasLegacyFence: boolean;
  hasDisplayMath: boolean;
}

/** Project source coordinates and compatibility IDs only at the existing semantic boundary. */
export interface LoweringFragment {
  readonly nodes: readonly LocalNode[];
  readonly regionNodes: number;
  readonly syntaxNodes: number;
  readonly facts: Readonly<CheckpointNodeFacts>;
}

export function lowerSyntax(blocks: Sequence<GreenBlock> | FlatBlock[], hasLexical: boolean, window?: {
  firstSpan: number; from: number; to: number; firstId: number;
}, markStatic = false, output?: { ownedAttrs?: Record<string, string>[]; facts: CheckpointNodeFacts; regionNodes?: number; syntaxNodes?: number },
  fragments?: ReadonlyMap<FlatBlock, LoweringFragment>,
): LocalNode[] {
  let serial = window?.firstId ?? 0;
  const reserved = hasLexical ? new Map<GreenNode, LocalNode>() : undefined;
  // Shared parsing allocates HTML/token subtrees before converting root
  // Markdown. Keep both allocation phases, including discarded IDs.
  const fragmentBases = fragments && new Map<FlatBlock, number>();
  function lowerFragment(fragment: LoweringFragment, lexicalBase: number, base: number): LocalNode[] {
    const markdownBase = serial - fragment.regionNodes;
    serial += fragment.syntaxNodes - fragment.regionNodes;
    function place(node: LocalNode): LocalNode {
      const n = Number(node.id.slice(6));
      return { ...node, id: 'local-' + (n + (n < fragment.regionNodes ? lexicalBase : markdownBase)),
        range: { start: node.range.start + base, end: node.range.end + base },
        ...(node.children && { children: node.children.map(place) }) };
    }
    return fragment.nodes.map(place);
  }
  const nextId = () => 'local-' + serial++;
  function copyAttrs(node: GreenNode): Record<string, string> {
    const attrs = Object.assign(Object.create(null), node.attrs) as Record<string, string>;
    output?.ownedAttrs?.push(attrs);
    return attrs;
  }
  function materialize(node: GreenNode, base: number): LocalNode {
    if (node.type === 'text') {
      return {
        type: 'text', id: nextId(), range: { start: base + node.from, end: base + node.to }, value: node.value,
      };
    }
    const existing = reserved?.get(node);
    if (existing) return existing;
    if (output) {
      if (node.type === 'component' && node.name === 'else') output.facts.hasElse = true;
      else if (node.type === 'code' && (node.lang ?? '').trim().toLowerCase() === 'reactive-md') {
        output.facts.hasLegacyFence = true;
      } else if (node.type === 'math' || node.type === 'inlineMath') output.facts.hasDisplayMath = true;
    }
    if (node.componentLeaf) {
      return {
        type: node.type,
        id: nextId(),
        range: { start: base + node.from, end: base + node.to },
        name: node.name!,
        ...(node.hostForm ? { hostForm: node.hostForm } : {}),
        attrs: copyAttrs(node),
        children: [],
      };
    }
    // Common parser nodes have fixed shapes; avoid copying Green-only fields
    // and building temporary rest objects for every row cell and prose node.
    switch (node.type) {
      case 'paragraph': case 'heading': case 'strong': case 'emphasis':
      case 'delete': case 'blockquote': case 'linkReference':
      case 'tableCell': case 'tableRow': {
        const children = node.children!.map(child => materialize(child, base));
        const id = nextId();
        const range = { start: base + node.from, end: base + node.to };
        return node.type === 'heading'
          ? { type: node.type, id, range, depth: node.depth, children }
          : { type: node.type, id, range, children };
      }
      case 'interpolation': case 'math': case 'inlineMath': case 'inlineCode':
        return { type: node.type, id: nextId(), range: { start: base + node.from, end: base + node.to }, value: node.value };
    }
    const { type, from, to, lexical: _lexical, componentLeaf: _componentLeaf, discardedParagraph, attrs, align, children, tableBody, ...fields } = node;
    let lowered = children?.map(child => materialize(child, base));
    if (tableBody) {
      lowered ??= [];
      let rowStart = base + tableBody.from;
      for (const row of sequenceItems(tableBody.rows)) {
        if (row.node) lowered.push(materialize(row.node, rowStart));
        rowStart += row.width;
      }
    }
    if (discardedParagraph) serial++;
    return {
      type,
      id: nextId(),
      range: { start: base + from, end: base + to },
      ...fields,
      ...(attrs ? { attrs: copyAttrs(node) } : {}),
      ...(align ? { align: [...align] } : {}),
      ...(lowered ? { children: lowered } : {}),
    } as LocalNode;
  }

  function reserve(node: GreenNode, base: number): void {
    for (const child of node.children ?? []) reserve(child, base);
    const body = node.tableBody;
    if (body?.lexicalRows) {
      let rowStart = base + body.from;
      for (const row of sequenceItems(body.rows)) {
        if (row.node && row.hasLexical) reserve(row.node, rowStart);
        rowStart += row.width;
      }
    }
    if (isLexical(node)) reserved!.set(node, materialize(node, base));
  }

  if ((hasLexical || fragments) && !Array.isArray(blocks)) {
    let start = 0;
    for (const block of sequenceItems(blocks)) {
      const fragment = fragments?.get(block);
      if (fragment) {
        fragmentBases!.set(block, serial);
        serial += fragment.regionNodes;
      } else if (block.node && block.hasLexical) reserve(block.node, start);
      start += block.width;
    }
  }

  if (output) output.regionNodes = serial;
  let start = window?.from ?? 0;
  const result: LocalNode[] = [];
  const items = Array.isArray(blocks) ? blocks : sequenceItems(blocks, window?.firstSpan);
  for (const block of items) {
    if (window && start >= window.to) break;
    const fragment = fragments?.get(block);
    if (fragment) {
      if (output) {
        output.facts.hasElse ||= fragment.facts.hasElse;
        output.facts.hasLegacyFence ||= fragment.facts.hasLegacyFence;
        output.facts.hasDisplayMath ||= fragment.facts.hasDisplayMath;
      }
      result.push(...lowerFragment(fragment, fragmentBases!.get(block)!, start));
    } else if (block.node) {
      const node = materialize(block.node, start);
      if (markStatic) markStaticBlock(node, block);
      result.push(node);
    }
    start += block.width;
  }
  if (output) output.syntaxNodes = serial;
  return result;
}

/** One-shot, absolute-coordinate static roots need no checkpoint index. */
export type FlatBlock = Pick<GreenBlock, 'node' | 'width'>;

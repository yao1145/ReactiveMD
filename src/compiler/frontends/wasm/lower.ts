import type { GreenNode } from '../../core/syntax/syntax';
import type { LocalNode } from '../../../local/types';

export interface ColdSyntaxFacts {
  plan?: Uint32Array;
  hasAuthorContent?: boolean;
  hasAuthorOrDeclarations: boolean;
  displayFormulas: string[];
  ownedAttrs: Record<string, string>[];
}

// No edit tree survives a one-shot compilation. Lower a root as soon as
// its block closes. Each lexical subtree claims its unnumbered descendants
// in postorder, then its own ID. Remaining Markdown IDs follow at EOF.
export function coldLowering(cold: ColdSyntaxFacts, header: { reserved: number }) {
  const nodes: LocalNode[] = [];
  const pending: LocalNode[] = [];
  const facts = { hasElse: false, hasLegacyFence: false, hasDisplayMath: false };
  let serial = 0;
  function next() { return 'local-' + (header.reserved + serial++); }
  function assign(from: number) {
    for (let i = from; i < pending.length; i++) pending[i].id = next();
    pending.length = from;
  }

  function lower(node: GreenNode, base: number): LocalNode {
    const first = pending.length;
    const type = node.type;
    const range = { start: base + node.from, end: base + node.to };
    if (type === 'text') {
      const text = { type, id: '', range, value: node.value };
      pending.push(text);
      return text;
    }
    let children: LocalNode[] | undefined;
    if (node.children) {
      children = [];
      for (const child of node.children) children.push(lower(child, base));
    }
    const math = type === 'math' || type === 'inlineMath';
    const lexical = node.lexical || math || type === 'interpolation';
    if (lexical) {
      assign(first);
      if (node.discardedParagraph) serial++;
    }
    const id = lexical ? next() : '';
    const attrs = node.attrs;
    if (attrs) cold.ownedAttrs.push(attrs);
    if (header.reserved && (type === 'authorCss' || type === 'authorJavaScript' || type === 'extendedHtmlRaw'
      || (attrs && (Object.hasOwn(attrs, 'css') || Object.hasOwn(attrs, 'action-id'))))) cold.hasAuthorContent = true;
    let output: LocalNode;
    if (type === 'component') {
      const name = node.name!;
      if (name === 'else') facts.hasElse = true;
      cold.hasAuthorOrDeclarations ||= name === 'const' || name === 'computed' || name === 'dataset'
        || name === 'external' || (!!attrs && (Object.hasOwn(attrs, 'css') || Object.hasOwn(attrs, 'action-id')));
      output = { type, id, range, name, attrs, children };
    } else if (math || type === 'interpolation' || type === 'inlineCode') {
      if (math) {
        facts.hasDisplayMath = true;
        cold.displayFormulas.push(node.value ?? '');
      }
      output = { type, id, range, value: node.value };
    } else if (type === 'paragraph' || type === 'tableCell' || type === 'tableRow'
        || type === 'strong' || type === 'emphasis' || type === 'delete'
        || type === 'blockquote' || type === 'linkReference') {
      output = { type, id, range, children };
    } else if (type === 'heading') {
      output = { type, id, range, depth: node.depth, children };
    } else {
      if (type === 'code' && (node.lang ?? '').trim().toLowerCase() === 'reactive-md') facts.hasLegacyFence = true;
      const { from: _from, to: _to, lexical: _lexical, discardedParagraph: _discarded, children: _children, ...data } = node;
      output = { ...data, id, range, ...(children && { children }) } as LocalNode;
    }
    if (!lexical) pending.push(output);
    return output;
  }
  return {
    get serial() { return serial; },
    segment(node: LocalNode, size: number) {
      nodes.push(node);
      serial += size;
      if (cold.displayFormulas.length) facts.hasDisplayMath = true;
    },
    push(node: GreenNode, base: number) { nodes.push(lower(node, base)); },
    finish() {
      const regionNodes = serial + header.reserved;
      assign(0);
      return { nodes, regionNodes, syntaxNodes: serial + header.reserved, checkpointFacts: facts };
    },
  };
}

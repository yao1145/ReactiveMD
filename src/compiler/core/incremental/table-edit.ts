import { parseTableDataRow, DocumentContextRequired, type BlockOptions } from '../syntax/block-parser';
import type { SourceEdit, SyntaxRevision } from './revision';
import { concatSequence, locateSequence, sequenceOf, sizeOfSequence, splitSequence, type Sequence } from '../syntax/sequence';
import type { SourceText } from '../syntax/source-text';
import { syntaxFacts, type GreenBlock, type GreenNode } from '../syntax/syntax';

export function replaceSpan(tree: Sequence<GreenBlock>, index: number, replacement: GreenBlock): Sequence<GreenBlock> {
  const [before, rest] = splitSequence(tree, index);
  const [, after] = splitSequence(rest, 1);
  return concatSequence(concatSequence(before, sequenceOf([replacement], span => span.width)), after);
}

/** A rectangular data row has the table's column state as its checkpoint. */
export function editTableRow(
  source: SourceText,
  options: BlockOptions,
  previous: SyntaxRevision,
  edit: SourceEdit,
): SyntaxRevision | undefined {
  const outer = locateSequence(previous.tree, edit.from);
  const root = outer?.item.node;
  if (!outer || !root) return;
  const direct = root.type === 'table';
  const table = direct ? root : (root.type === 'component' || root.type === 'hostComponent')
    && root.children?.length === 1 && root.children[0].type === 'table' ? root.children[0] : undefined;
  const body = table?.tableBody;
  if (!table || !body) return;
  const bodyStart = outer.start + body.from;
  const row = locateSequence(body.rows, edit.from - bodyStart);
  if (!row?.item.node) return;
  const rowStart = bodyStart + row.start;
  const oldEnd = rowStart + row.item.node.to;
  if (edit.to > oldEnd) return;

  const delta = edit.from + edit.inserted - edit.to;
  const end = oldEnd + delta;
  const width = row.item.width + delta;
  if (width <= 0 || end <= rowStart) return;
  const text = source.slice(rowStart, end);
  if (/[\r\n]/.test(text)) return;
  // A row is parsed without the surrounding definition index. Resolve
  // possible reference links through the normal document path instead.
  if (previous.hasDocumentReferences && text.includes('[')) return;
  let next: GreenBlock | undefined;
  try {
    next = parseTableDataRow({ from: rowStart, end, next: rowStart + width, text }, body.columns, options);
  } catch (error) {
    if (!(error instanceof DocumentContextRequired)) throw error;
    return;
  }
  if (!next) return;

  const newTable: GreenNode = {
    ...table,
    to: table.to + delta,
    tableBody: {
      ...body,
      rows: replaceSpan(body.rows, row.index, next),
      syntaxNodes: body.syntaxNodes - row.item.syntaxNodes + next.syntaxNodes,
      lexicalRows: body.lexicalRows - Number(row.item.hasLexical) + Number(next.hasLexical),
    },
  };
  const node = direct ? newTable : { ...root, to: root.to + delta, children: [newTable] };
  const replacement: GreenBlock = {
    node, width: outer.item.width + delta, ...syntaxFacts(node),
  };
  return {
    ...(previous.hasDocumentReferences && { hasDocumentReferences: true as const }),
    tree: replaceSpan(previous.tree, outer.index, replacement),
    syntaxNodes: previous.syntaxNodes - outer.item.syntaxNodes + replacement.syntaxNodes,
    lexicalSpans: previous.lexicalSpans - Number(outer.item.hasLexical) + Number(replacement.hasLexical),
    semanticSpans: previous.semanticSpans - Number(outer.item.hasSemantics) + Number(replacement.hasSemantics),
    authorSpans: previous.authorSpans - Number(outer.item.hasAuthorOrDeclarations) + Number(replacement.hasAuthorOrDeclarations),
    work: {
      reparsedFrom: rowStart,
      reparsedTo: rowStart + width,
      scannedCodeUnits: text.length,
      parsedSpans: 1,
      reusedSpans: sizeOfSequence(previous.tree) - 1,
      reusedTableRows: sizeOfSequence(body.rows) - 1,
    },
  };
}

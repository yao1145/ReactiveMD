import { checkpointReferences } from '../syntax/checkpoint-references';
import { BlockParser, DocumentContextRequired, type BlockOptions } from '../syntax/block-parser';
import {
  concatSequence, locateSequence, sequenceItems, sequenceOf, sizeOfSequence, splitSequence, type Sequence,
} from '../syntax/sequence';
import type { SourceText } from '../syntax/source-text';
import type { GreenBlock } from '../syntax/syntax';
import { editTableRow } from './table-edit';

export interface SyntaxWork {
  readonly reparsedFrom: number;
  readonly reparsedTo: number;
  readonly scannedCodeUnits: number;
  readonly parsedSpans: number;
  readonly reusedSpans: number;
  readonly reusedTableRows?: number;
}

export interface SyntaxRevision {
  readonly tree: Sequence<GreenBlock>;
  readonly hasDocumentReferences?: true;
  readonly syntaxNodes: number;
  readonly lexicalSpans: number;
  readonly semanticSpans: number;
  readonly authorSpans: number;
  readonly work: SyntaxWork;
}

export interface SourceEdit {
  readonly from: number;
  readonly to: number;
  readonly inserted: number;
}

export function parseRevision(
  source: SourceText,
  options: BlockOptions,
  previous?: SyntaxRevision,
  edit?: SourceEdit,
): SyntaxRevision {
  if (previous && edit) {
    const table = editTableRow(source, options, previous, edit);
    if (table) return table;
  }
  const old = previous?.tree ?? null;
  let prefixCount = 0;
  let restart = 0;
  if (edit && old) {
    const enclosing = locateSequence(old, Math.max(0, edit.from - 1));
    if (enclosing) {
      // A changed line can alter its preceding block's lookahead. Trivia is
      // coalesced, so reaching the preceding content block takes at most two seeks.
      const before = locateSequence(old, enclosing.start - 1);
      const content = before && !before.item.node ? locateSequence(old, before.start - 1) : before;
      const checkpoint = content ?? before ?? enclosing;
      prefixCount = checkpoint.index;
      restart = checkpoint.start;
    }
  }

  const references = previous === undefined ? checkpointReferences(source) : undefined;
  const parser = new BlockParser(source, restart, options, references);
  const blocks: GreenBlock[] = [];
  let syntaxNodes = previous?.syntaxNodes ?? 0;
  let lexicalSpans = previous?.lexicalSpans ?? 0;
  let semanticSpans = previous?.semanticSpans ?? 0;
  let authorSpans = previous?.authorSpans ?? 0;
  const oldSuffix = edit ? locateSequence(old, edit.to) : undefined;
  const oldCount = sizeOfSequence(old);
  let suffixIndex = oldSuffix?.index ?? oldCount;
  let oldOffset = oldSuffix?.start ?? -1;
  const suffix = sequenceItems(old, suffixIndex)[Symbol.iterator]();
  const delta = edit ? edit.from + edit.inserted - edit.to : 0;

  for (;;) {
    if (edit && oldSuffix && parser.position >= edit.from + edit.inserted) {
      const corresponding = parser.position - delta;
      while (oldOffset < corresponding && suffixIndex < oldCount) {
        const next = suffix.next();
        if (next.done) break;
        oldOffset += next.value.width;
        suffixIndex++;
      }
      // Exact suffix text follows from the edit contract. Both parsers are
      // outside every container here and will see the same next physical line.
      if (suffixIndex < oldCount && corresponding === oldOffset && corresponding >= edit.to) break;
    }
    const next = parser.read();
    if (!next) {
      suffixIndex = oldCount;
      break;
    }
    blocks.push(next);
    syntaxNodes += next.syntaxNodes;
    lexicalSpans += Number(next.hasLexical);
    semanticSpans += Number(next.hasSemantics);
    authorSpans += Number(next.hasAuthorOrDeclarations);
  }

  if (references && references.seen !== references.definitions.size) {
    throw new DocumentContextRequired(0, 'Reference definition in an opaque or nested block');
  }
  const middle = sequenceOf(blocks, block => block.width);
  const [prefix, remaining] = splitSequence(old, prefixCount);
  const [removed, tail] = splitSequence(remaining, suffixIndex - prefixCount);
  for (const block of sequenceItems(removed)) {
    syntaxNodes -= block.syntaxNodes;
    lexicalSpans -= Number(block.hasLexical);
    semanticSpans -= Number(block.hasSemantics);
    authorSpans -= Number(block.hasAuthorOrDeclarations);
  }
  return {
    ...(references ? { hasDocumentReferences: true as const } : {}),
    tree: concatSequence(concatSequence(prefix, middle), tail),
    syntaxNodes,
    lexicalSpans,
    semanticSpans,
    authorSpans,
    work: {
      reparsedFrom: restart,
      reparsedTo: parser.position,
      scannedCodeUnits: parser.inspectedTo - restart,
      parsedSpans: blocks.length,
      reusedSpans: prefixCount + oldCount - suffixIndex,
    },
  };
}

export function unchangedWork(revision: SyntaxRevision): SyntaxWork {
  return { reparsedFrom: 0, reparsedTo: 0, scannedCodeUnits: 0, parsedSpans: 0, reusedSpans: sizeOfSequence(revision.tree) };
}

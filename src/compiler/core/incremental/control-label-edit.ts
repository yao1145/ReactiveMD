import type { LocalCompileResult, LocalNode } from '../../../local/types';
import type { sourceChange } from '../../../local/source/source-change';

type Success = Extract<LocalCompileResult, { ok: true }>;

const safeLabel = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,!?:()_-]*$/u;
const lineSeparators = /^(?:\r?\n)+$/;
const quotedAttribute = /([a-z][a-z0-9-]*)[ \t]*=[ \t]*(?:"([^"\\<>\r\n]*)"|'([^'\\<>\r\n]*)')/gy;

/** Keep this path on leaf controls with independent, explicitly named state. */
export function flatNumericControls(result: Success): boolean {
  const doc = result.document;
  if (doc.nodes.length < 2 || doc.nodes.length !== Object.keys(doc.bindings).length
    || doc.capabilities || doc.macroConfigKey || doc.themeRange || doc.dynamicConstraints
    || doc.validations || doc.externals || doc.computations || doc.choiceConstraints || doc.bindingSlots) return false;
  let end = 0;
  for (const node of doc.nodes) {
    const bind = node.attrs?.bind;
    if (node.type !== 'component' || (node.name !== 'slider' && node.name !== 'number')
      || node.children?.length || node.fallback || typeof bind !== 'string' || bind.startsWith('@')
      || !Object.hasOwn(doc.bindings, bind) || doc.bindings[bind].nodeIds.length !== 1
      || doc.bindings[bind].nodeIds[0] !== node.id || doc.bindings[bind].type !== 'number'
      || (node.range.start !== end && !lineSeparators.test(doc.source.slice(end, node.range.start)))
      || (end !== 0 && node.range.start === end)) return false;
    end = node.range.end;
  }
  return end === doc.source.length || lineSeparators.test(doc.source.slice(end));
}

function labelRange(text: string, name: string): { start: number; end: number; value: string } | undefined {
  const opener = `<${name}`;
  if (!text.startsWith(opener)) return undefined;
  let offset = opener.length;
  let label: ReturnType<typeof labelRange>;
  while (offset < text.length) {
    const beforeSpace = offset;
    while (text[offset] === ' ' || text[offset] === '\t') offset++;
    if (text.length - offset <= 2 && /^(?:\/?>)$/.test(text.slice(offset))) return label;
    if (beforeSpace === offset) return undefined;
    quotedAttribute.lastIndex = offset;
    const attribute = quotedAttribute.exec(text);
    if (!attribute) return undefined;
    offset = quotedAttribute.lastIndex;
    if (attribute[1] !== 'label') continue;
    if (label) return undefined;
    const value = attribute[2] ?? attribute[3];
    label = { start: offset - 1 - value.length, end: offset - 1, value };
  }
  return undefined;
}

export function editControlLabel(previous: Success, source: string, edit: ReturnType<typeof sourceChange>):
  { result: Success; sharedNodes: number; characters: number; index: number } | undefined {
  const roots = previous.document.nodes;
  let low = 0, high = roots.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (roots[middle].range.end < edit.oldTo) low = middle + 1;
    else high = middle;
  }
  const node = roots[low];
  if (!node || node.range.start > edit.from) return undefined;
  const replacement = replaceControlLabel(node, previous.document.source, source, edit);
  if (!replacement) return undefined;
  const nodes = roots.slice();
  nodes[low] = replacement;
  if (edit.delta) {
    for (let index = low + 1; index < nodes.length; index++) {
      const prior = nodes[index];
      nodes[index] = { ...prior, range: { start: prior.range.start + edit.delta, end: prior.range.end + edit.delta } };
    }
  }
  return { result: { ...previous, document: { ...previous.document, source, nodes } },
    sharedNodes: edit.delta ? low : roots.length - 1, characters: replacement.range.end - replacement.range.start, index: low };
}

export function replaceControlLabel(
  node: LocalNode, previousSource: string, source: string, edit: ReturnType<typeof sourceChange>,
): LocalNode | undefined {
  const { start, end } = node.range;
  const length = end - start, nextLength = length + edit.delta;
  if (length > 4096 || nextLength > 4096 || nextLength <= 0) return undefined;
  const label = labelRange(previousSource.slice(start, end), node.name!);
  if (!label || label.value !== node.attrs?.label || !safeLabel.test(label.value)
    || edit.from < start + label.start || edit.oldTo > start + label.end) return undefined;
  const value = source.slice(start + label.start, start + label.end + edit.delta);
  if (!safeLabel.test(value)) return undefined;
  return { ...node, attrs: { ...node.attrs, label: value }, range: { start, end: end + edit.delta } };
}

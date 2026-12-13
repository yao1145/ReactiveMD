import type { BlockOptions } from '../../core/syntax/block-parser';
import { componentTag, type ComponentTag } from '../../core/syntax/component-tags';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import { parseInline, type InlineOptions } from './references';
import type { GreenNode } from '../../core/syntax/syntax';
import { SOURCE_REVISION } from '../../../local/parsing/source-revision';
import { standaloneTheme, themeNameFrom, themeTagAt } from '../../../local/parsing/theme-declaration';
import { LOCAL_SYNTAX_VERSION } from '../../../local/types';

// Inline parsing returns freshly allocated, unshared nodes. Translate these
// before publication rather than rebuilding a subtree for each nesting level.
export function shiftFresh(nodes: readonly GreenNode[], delta: number): readonly GreenNode[] {
  if (delta) for (const node of nodes) {
    const fresh = node as { from: number; to: number };
    fresh.from += delta;
    fresh.to += delta;
    if (node.children) shiftFresh(node.children, delta);
  }
  return nodes;
}

const inlineHtml = new Map([
  ['sub', 'sub'], ['sup', 'sup'], ['mark', 'mark'], ['span', 'span'], ['u', 'underline'],
]);

/** Preserve external component identity through the shared IR lowering. */
export function componentKind(options: BlockOptions, name: string, form: 'leaf' | 'container' | 'inline') {
  return options.externalNames.has(name)
    ? { type: 'hostComponent' as const, hostForm: form }
    : { type: 'component' as const };
}

function nativeInline(text: string, at: number, tag: ComponentTag, options: InlineOptions): GreenNode | undefined {
  if (options.components.has(tag.name) || options.externalNames.has(tag.name) || Object.keys(tag.attrs).length) return;
  if (tag.name === 'br') return { type: 'break', from: at, to: at + tag.end, lexical: true, attrs: tag.attrs };
  const type = inlineHtml.get(tag.name);
  if (!type || tag.selfClosing) return;
  const value = paired(text, at, tag, options, true);
  if (!value) return;
  const { name: _name, ...fields } = value;
  return { ...fields, type };
}

export interface Prologue extends Pick<ParsedLocal, 'versionDeclaration' | 'theme' | 'themeRange'> {
  reserved: number;
}

export function readHeader(source: string, start: number, end: number, header: Prologue): boolean {
  if (source.startsWith('<!--', start)) {
    const value = source.slice(start, end).trimEnd();
    if (!value.endsWith('-->') || value.indexOf('-->') !== value.length - 3 || value.startsWith('<!-->')) return false;
    const match = SOURCE_REVISION.exec(value);
    if (match) {
      if (header.versionDeclaration || header.theme || match[1] !== LOCAL_SYNTAX_VERSION
        || match[2] && match[2] !== 'macros' || end < source.length && !/^\r?\n/.test(source.slice(end, end + 2))) return false;
      header.versionDeclaration = { version: match[1], range: { start, end: start + value.length },
        ...(match[2] ? { features: ['macros'] } : {}) };
    } else if (/reactive-md/i.test(value)) return false;
  } else {
    const tag = themeTagAt(source, start, end);
    if (!tag || header.theme || tag.closing || !standaloneTheme(source, tag)) return false;
    const theme = themeNameFrom(tag.rest);
    if (!theme.name) return false;
    header.theme = theme.name;
    header.themeRange = { start, end: tag.end };
  }
  header.reserved++;
  return true;
}

function paired(text: string, at: number, tag: ComponentTag, options: InlineOptions, inline: boolean) {
  const start = at + tag.end;
  const closeAt = text.indexOf('<', start);
  if (closeAt < 0) return;
  let closeLength = tag.name.length + 3;
  if (!text.startsWith('</' + tag.name + '>', closeAt)) {
    const close = componentTag(text.slice(closeAt), true);
    if (!close?.closing || close.name !== tag.name) return;
    closeLength = close.end;
  }
  const value = text.slice(start, closeAt);
  if (/^[ \t>#]|^[-+*](?:\s|$)|^\d+[.)](?:\s|$)|[\r\n]|^(\x60{3}|~{3}|\$\$)/.test(value)
    || /^([*_-])(?:[ \t]*\1){2,}[ \t]*$/.test(value)) return;
  if (options.labels?.size && value.includes('[')) return;
  const content = parseInline(value, 0, value.replace(/[ \t]+$/, '').length, options);
  if (!content) return;
  const body = shiftFresh(content, start);
  const children = inline || !body.length ? body : [
    { type: 'paragraph' as const, from: start, to: closeAt, children: body },
  ];
  const node: GreenNode = { ...componentKind(options, tag.name, inline ? 'inline' : 'container'),
    name: tag.name, attrs: tag.attrs, lexical: true,
    from: at, to: closeAt + closeLength, children, discardedParagraph: inline && children.length > 0 };
  return node;
}

export function singleLineComponent(text: string, options: BlockOptions, tag?: ComponentTag): GreenNode | undefined {
  if (!tag || tag.closing || tag.selfClosing) return;
  const schema = options.components.get(tag.name);
  const inline = schema?.form === 'inline';
  if ((!inline && schema?.form !== 'container') || schema?.structure.rule === 'raw-body') return;
  const result = paired(text, 0, tag, options, inline);
  if (!result || !/^[ \t]*$/.test(text.slice(result.to))) return;
  if (inline) return { type: 'paragraph', from: 0, to: text.length, children: [result] };
  return result;
}

export function inlineComponents(text: string, options: BlockOptions): GreenNode[] | undefined {
  const nodes: GreenNode[] = [];
  let offset = 0;
  while (offset < text.length) {
    const at = text.indexOf('<', offset);
    const prose = text.slice(offset, at < 0 ? text.length : at);
    // Delimiters spanning a component need the full document grammar.
    if (/[\x60$\\\[\]]/.test(prose) || /[\r\n]$/.test(prose)) return;
    if (/[*_~]/.test(prose)) {
      // Only closed, whitespace-separated spans are independent of the
      // neighbouring inline component's punctuation and attention rules.
      const plain = prose.replace(/(?:^|\s)(\*\*|__|~~|\*|_)[\p{L}\p{N} .-]+\1(?=\s|$)/gu, ' ');
      if (/[*_~]/.test(plain) || (at >= 0 && !/\s$/.test(prose)) || (offset && !/^\s/.test(prose))) return;
    }
    const children = parseInline(prose, 0, prose.length, options);
    if (!children) return;
    nodes.push(...shiftFresh(children, offset));
    if (at < 0) break;
    const tag = componentTag(text.slice(at), true);
    if (!tag || tag.closing) return;
    const component = !tag.selfClosing && options.components.get(tag.name)?.form === 'inline'
      ? paired(text, at, tag, options, true) : nativeInline(text, at, tag, options);
    if (!component) return;
    nodes.push(component);
    offset = component.to;
  }
  return nodes;
}

import { MAX_LOCAL_DATA_DOCUMENT_CELLS, MAX_LOCAL_DATA_DOCUMENT_ROWS, MAX_LOCAL_PLOT_POINTS,
  MAX_LOCAL_VALIDATIONS } from '../../../contracts/limits';
import { LOCAL_SYNTAX_VERSION, type LocalBinding, type LocalCompileResult, type LocalDocument, type LocalDocumentKernel, type LocalNode } from '../../../local/types';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import type { ColdSyntaxFacts } from './lower';
import { RECORD_WORDS } from './wasm';
import { Kind } from './structured';
import type { SinglePassDefaults } from '../../core/session/compiler';
import { freezeManifest } from './preset';
import { publishDependencyIndex } from '../../core/publication/dependency-index';

export type DirectProfile = {
  reserved: string[];
  valueRules: LocalDocumentKernel['valueRules'];
  dependencyRules: NonNullable<LocalDocumentKernel['dependencyRules']>;
};
const empty: readonly string[] = Object.freeze([]);
const integer = /^(?:0|[1-9]\d{0,5})$/;
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const label = /^[A-Za-z0-9\u3400-\u9fff][A-Za-z0-9\u3400-\u9fff ._()+-]{0,95}$/;
const formula = /^ *y *= *x(?: *[+-] *[1-9]\d{0,3})? *$/;
const numeric = /^([A-Za-z][A-Za-z0-9_]{0,47})(?: *[+*-] *(?:0|[1-9]\d{0,5}))?$/;
const rowList = /^\{\{ *\[ *((?:0|[1-9]\d{0,5})(?: *, *(?:0|[1-9]\d{0,5}))*) *\] *\}\}$/;
const itemRead = /^\{\{ *item *\}\}$/;
const comparison = /^\{\{ *(([A-Za-z][A-Za-z0-9_]{0,47}) *(?:[<>]=?|==|!=) *(?:0|[1-9]\d{0,5})) *\}\}$/;

// This is a closed grammar, not a second error-reporting implementation.
// Each production below must prove its attribute, scope, ownership and
// budget constraints. On uncertainty drop the private product; the normal
// semantic pass still sees the original nodes and produces all diagnostics.
const attributes: Record<string, string[]> = {
  panel: ['title'], alert: ['title', 'tone'], badge: ['tone'],
  slider: ['bind', 'initial', 'label', 'min', 'max'], number: ['bind', 'initial', 'label', 'min', 'max'],
  counter: ['bind', 'initial', 'label', 'min', 'max'], input: ['bind', 'initial', 'label'],
  textarea: ['bind', 'initial', 'label'], choices: ['bind', 'initial', 'label'],
  'radio-group': ['bind', 'initial', 'label'],
  toggle: ['bind', 'initial', 'label'], checkbox: ['bind', 'initial', 'label'],
  select: ['bind', 'initial', 'label'], option: ['value'], tabs: ['label'], tab: ['label'],
  diagram: ['label'], node: ['id', 'label'], edge: ['from', 'to'],
  validation: ['fields', 'message', 'when'], plot: ['min', 'max', 'label'],
  chart: ['title'], table: ['label'], 'data-table': ['rows', 'key', 'max-rows', 'label'],
  column: ['label', 'value'],
};
const parent: Record<string, string> = { tab: 'tabs', node: 'diagram', edge: 'diagram', column: 'data-table' };
const prose = new Set(['heading', 'paragraph', 'text', 'emphasis', 'strong', 'delete', 'inlineCode', 'break',
  'link', 'linkReference', 'definition', 'thematicBreak', 'table', 'tableRow', 'tableCell']);
const onlyText = (nodes: LocalNode[]) => nodes.length === 1 && nodes[0].type === 'text' && !!nodes[0].value?.trim();
const decline = Symbol('requires-general-semantics');
function check(condition: unknown): asserts condition {
  if (!condition) throw decline;
}
function tableShape(nodes: LocalNode[], chart: boolean) {
  check(nodes.length === 1 && nodes[0].type === 'table');
  const rows = nodes[0].children!;
  check(rows.length >= 2 && rows.length <= 100 && rows[0].children?.length === 2);
  const header = rows[0].children.map(cell => {
    check(onlyText(cell.children!));
    const value = cell.children![0].value!;
    check(label.test(value) && value === value.trim());
    return value;
  });
  check(header[0] !== header[1]);
  const rowIds = rows.slice(1).map(row => {
    check(row.children?.length === 2);
    return Object.freeze(row.children.map((cell, i) => {
      const content = cell.children!;
      check(content.length === 1);
      if (chart) check(content[0].type === 'text' && (i ? integer : label).test(content[0].value!));
      else check(content[0].type === 'text' || content[0].type === 'interpolation');
      return cell.id;
    }));
  });
  return Object.freeze({ header: Object.freeze(header), rowIds: Object.freeze(rowIds) });
}

export interface DirectCompiler {
  readonly options: SinglePassDefaults;
  compile(source: string, parsed: ParsedLocal, cold: ColdSyntaxFacts): LocalCompileResult | undefined;
  forms(source: string, dest: Uint8Array, records: Uint32Array): boolean;
}

export function directCompiler(options: SinglePassDefaults, profile: DirectProfile): DirectCompiler {
  const key = options.componentConfigKey;
  const reserved = new Set(profile.reserved);
  function compile(source: string, parsed: ParsedLocal, cold: ColdSyntaxFacts): LocalCompileResult | undefined {
    // Verify against the same default registry revision as the differential
    // suite. A changed component contract must be audited before opting in.
    if (key !== 'rmd-f3aa0bd287bdbdfe' || parsed.versionDeclaration || parsed.theme ||
        parsed.hasAuthorOrDeclarations !== false ||
        parsed.diagnostics.length || parsed.checkpointFacts?.hasLegacyFence || parsed.checkpointFacts?.hasElse) return;
    const used = new Set<string>();
    const bindings: LocalDocument['bindings'] = {};
    const initialState: LocalDocument['initialState'] = {};
    const dependencies: Record<string, readonly string[]> = {};
    const validations: NonNullable<LocalDocument['validations']> = [];
    const shapes: Record<string, NonNullable<LocalDocument['tableShapes']>[string]> = {};
    const valueRules: Record<string, LocalDocumentKernel['valueRules'][string]> = {};
    const bindingAttributes: Record<string, { bind: string; initial: string }> = {};
    const dependencyRules: Record<string, DirectProfile['dependencyRules'][string]> = {};
    let rows = 0, cells = 0, points = 0;

    function bind(node: LocalNode, family: LocalBinding['family'], initial: string | number | boolean,
      extra?: Partial<LocalBinding>) {
      const raw = node.attrs!.bind;
      if (raw !== undefined) check(identifier.test(raw) && !reserved.has(raw));
      const name = raw ?? '@' + node.id;
      check(!(name in bindings));
      const type = typeof initial === 'boolean' ? 'boolean' : typeof initial === 'number' ? 'number' : 'string';
      bindings[name] = { family, name, nodeIds: [node.id], type, initial, owner: node.id, ...extra };
      initialState[name] = initial;
      bindingAttributes[name] = { bind: 'bind', initial: 'initial' };
      return name;
    }

    function component(node: LocalNode, owner?: string): string[] | undefined {
      const name = node.name!, attrs = node.attrs!, children = node.children!;
      check(Object.hasOwn(attributes, name) && (!parent[name] || parent[name] === owner));
      const schema = options.schemaByName.get(name);
      check(schema && attrs && children && (schema.form !== 'leaf' || !children.length));
      for (const prop in attrs) {
        const raw = attrs[prop];
        check(attributes[name].includes(prop) && Object.hasOwn(schema.props, prop) && raw.length <= 512);
        if (prop === 'label' || prop === 'title' || prop === 'message') check(label.test(raw) && raw === raw.trim());
        if (prop === 'tone') check(schema.props[prop].values?.includes(raw));
      }
      if (schema.structure.label === 'required') check(!!attrs.label);
      used.add(name);
      const rules = profile.valueRules[name], reads = profile.dependencyRules[name];
      if (rules?.length) valueRules[node.id] = Object.freeze(rules.map(rule => ({ ...rule })));
      if (reads) dependencyRules[node.id] = reads.selfBinding
        ? { selfBinding: { ...reads.selfBinding } } : { inlineMathReads: true };
      switch (name) {
        case 'panel': return ['@' + node.id];
        case 'alert': case 'tab': return;
        case 'slider': case 'counter': case 'number': {
          const min = attrs.min ?? schema.props.min.default;
          const max = attrs.max ?? schema.props.max.default;
          check((min === undefined || integer.test(String(min))) && (max === undefined || integer.test(String(max))));
          const initial = attrs.initial ?? min ?? 0;
          check(integer.test(String(initial)) && (min === undefined || +min <= +initial)
            && (max === undefined || +initial <= +max) && (min === undefined || max === undefined || +min < +max));
          return [bind(node, 'number', +initial, { ...(min !== undefined && { min: +min }),
            ...(max !== undefined && { max: +max }), step: 1 })];
        }
        case 'input': case 'textarea':
          check(!/[{}\\]/.test(attrs.initial ?? ''));
          return [bind(node, 'text', attrs.initial ?? '')];
        case 'toggle': case 'checkbox':
          check(attrs.initial === undefined || attrs.initial === 'true' || attrs.initial === 'false');
          return [bind(node, 'boolean', attrs.initial === 'true')];
        case 'option': case 'node': case 'badge':
          if (name === 'option') check(owner === 'select' || owner === 'radio-group' || owner === 'choices');
          check(onlyText(children) || (children.length === 1 && children[0].type === 'paragraph'
            && onlyText(children[0].children!)));
          return;
        case 'select': case 'choices': case 'radio-group': case 'tabs': {
          const select = name !== 'tabs';
          check(children.length > 0 && children.length <= 100);
          const values = children.map((child, i) => {
            check(child.type === 'component' && child.name === (select ? 'option' : 'tab'));
            const value = select ? child.attrs!.value : 'tab-' + (i + 1);
            check(!!value && /^[A-Za-z0-9_-]{1,48}$/.test(value));
            return value;
          });
          check(new Set(values).size === values.length && (!select || attrs.initial === undefined || values.includes(attrs.initial)));
          return [bind(node, select ? 'choice' : 'tabs', attrs.initial ?? values[0], { options: values })];
        }
        case 'diagram': {
          const ids = new Set<string>(), edges = new Set<string>();
          for (const child of children) {
            check(child.type === 'component');
            const a = child.attrs!;
            if (child.name === 'node') {
              check(!!a.id && identifier.test(a.id) && !ids.has(a.id) && !edges.size);
              ids.add(a.id);
            } else {
              check(child.name === 'edge' && ids.has(a.from) && ids.has(a.to) && a.from !== a.to);
              const edge = a.from + ':' + a.to;
              check(!edges.has(edge));
              edges.add(edge);
            }
          }
          check(ids.size > 0 && children.length <= 64);
          const values = [...ids];
          return [bind(node, 'diagram', values[0], { options: values })];
        }
        case 'edge': return;
        case 'table': case 'chart':
          shapes[node.id] = tableShape(children, name === 'chart');
          return;
        case 'plot':
          check(integer.test(attrs.min) && integer.test(attrs.max) && +attrs.min < +attrs.max &&
            children.length === 1 && children[0].type === 'math' && formula.test(children[0].value!));
          points += Number(schema.props.samples.default);
          check(points <= MAX_LOCAL_PLOT_POINTS);
          return;
        case 'data-table': {
          check(itemRead.test(attrs.key) && integer.test(attrs['max-rows']) && children.length > 0 && children.length <= 10
            && children.every(child => child.type === 'component' && child.name === 'column'));
          const list = rowList.exec(attrs.rows);
          check(list);
          const items = list[1].split(',').map(Number), max = +attrs['max-rows'];
          check(items.length <= max && max <= 100 && new Set(items).size === items.length);
          rows += max;
          cells += max * children.length;
          check(rows <= MAX_LOCAL_DATA_DOCUMENT_ROWS && cells <= MAX_LOCAL_DATA_DOCUMENT_CELLS);
          return ['item', bind(node, 'selection', '')];
        }
        case 'column':
          check(itemRead.test(attrs.value) && !!attrs.label);
          return ['item'];
        case 'validation': {
          const match = comparison.exec(attrs.when);
          check(match && attrs.fields === match[2] && bindings[match[2]]?.type === 'number' && attrs.message
            && validations.length < MAX_LOCAL_VALIDATIONS);
          validations.push({ nodeId: node.id, expression: match[1], dependencies: [match[2]],
            message: attrs.message, fields: [attrs.fields], range: { ...node.range } });
          return [match[2]];
        }
        default: throw decline;
      }
    }

    function visit(node: LocalNode, owner?: string): readonly string[] {
      if (node.type === 'text' && !node.attrs && !node.children) return dependencies[node.id] = empty;
      let names: string[] | undefined;
      if (node.type === 'component') {
        names = component(node, owner);
        owner = node.name;
      } else if (node.type === 'interpolation') {
        const match = numeric.exec(node.value!);
        check(match && bindings[match[1]]?.type === 'number');
        names = [match[1]];
      } else if (node.type === 'math') check(owner === 'plot');
      else check(prose.has(node.type) && !node.attrs);
      const children = node.children;
      if (children?.length === 1 && !names?.length) {
        // A wrapper with no reads can reuse the immutable dependency list
        // of its only child. Still visit every child and validate its scope.
        return dependencies[node.id] = visit(children[0], owner);
      }
      if (children) for (let i = 0; i < children.length; i++) {
        const reads = visit(children[i], owner);
        for (let j = 0; j < reads.length; j++) {
          const read = reads[j];
          if (!names) names = [read];
          else if (!names.includes(read)) names.push(read);
        }
      }
      return dependencies[node.id] = names?.length ? Object.freeze(names) : empty;
    }

    try {
      for (const node of parsed.nodes) visit(node);
      check(Object.keys(bindings).length > 0);
    } catch (error) {
      if (error !== decline) throw error;
      return;
    }
    const names = Object.freeze([...used]);
    const definitions = names.map(name => options.componentByName.get(name)!);
    if (!definitions.every(Boolean)) return;
    freezeManifest(definitions);
    for (const map of cold.ownedAttrs) Object.setPrototypeOf(map, Object.prototype);
    return { ok: true, diagnostics: [], document: {
      syntax: 'local', source, componentConfigKey: key, syntaxVersion: LOCAL_SYNTAX_VERSION, nodes: parsed.nodes,
      usedComponents: names, initialState, bindings, theme: 'default',
      ...(validations.length && { validations }),
      kernel: { valueRules: Object.freeze(valueRules), slotRelations: Object.freeze([]), retentionExclusions: empty,
        bindingAttributes: Object.freeze(bindingAttributes),
        ...(Object.keys(dependencyRules).length && { dependencyRules: Object.freeze(dependencyRules) }) },
      componentDefinitions: definitions, dependencies: publishDependencyIndex(dependencies),
      ...(Object.keys(shapes).length && { tableShapes: Object.freeze(shapes) }), requiresRuntime: true,
    } };
  }
  function forms(source: string, dest: Uint8Array, records: Uint32Array) {
    for (let i = 0, n = 0; i < records.length; i += RECORD_WORDS, n++) {
      if (records[i] !== Kind.Tag) continue;
      const arg = records[i + 6];
      if (!arg) return false;
      if (arg & 0x100000) continue;
      const name = source.slice(records[i + 4], records[i + 5]);
      if (!Object.hasOwn(attributes, name)) return false;
      const schema = options.schemaByName.get(name);
      if (!schema || schema.structure.rule === 'raw-body') return false;
      dest[n] = schema.form === 'leaf' ? 1 : schema.form === 'container' ? 2 : schema.form === 'inline' ? 3 : 0;
    }
    return true;
  }
  return { options, compile, forms };
}

import { kernelSlotBindings, kernelValueBinding, type NormalizedComponent } from '../../../contracts/component-kernel';
import { MAX_LOCAL_DOCUMENT_LENGTH } from '../../../contracts/limits';
import { compileExpression } from '../../../local/evaluation/expression/compile';
import { LocalExpressionError, MAX_EXPRESSION_LENGTH, RESERVED_NAMES } from '../../../local/evaluation/expression/values';
import { MACRO_NODE_PREFIX, MACRO_SYMBOL_PREFIX } from '../../../local/evaluation/expression/internal-names';
import { Parser, rewriteExpressionReferences, type Ast } from '../../../local/evaluation/expression/syntax';
import type { LocalDiagnosticRelatedRange, LocalNode, LocalValue, SourceRange } from '../../../local/types';
import { openingTag } from './compiler-attributes';
import type { ReportDiagnostic } from './compiler-structure';
import { fullInterpolation, IDENTIFIER, MAX_LOCAL_NAME_LENGTH, scanInterpolations } from './compiler-values';

const MACRO_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ARGUMENT_NAME = /^[a-z][a-z0-9]*$/;
const MAX_DEFINITIONS = 50;
const MAX_SIGNATURE = 20;
const MAX_INSTANCES = 200;
const MAX_DEPTH = 8;

interface Definition {
  node: LocalNode;
  name: string;
  params: string[];
  outputs: string[];
  locals: Set<string>;
  calls: LocalNode[];
}

interface Symbol {
  key: string;
  literal?: LocalValue;
  argument?: SourceRange;
}

interface Instance {
  path: string;
  symbols: ReadonlyMap<string, Symbol>;
  origin: readonly LocalDiagnosticRelatedRange[];
  callRange: SourceRange;
  mathScope?: Readonly<Record<string, string>>;
  next: number;
}

class MacroFailure extends Error {
  related: LocalDiagnosticRelatedRange[] = [];
  constructor(readonly code: string, readonly range: SourceRange, message: string) { super(message); }
}

function fail(code: string, at: LocalNode | SourceRange, message: string): never {
  throw new MacroFailure(code, 'range' in at ? at.range : at, message);
}

function attributeRange(source: string, node: LocalNode, name: string): SourceRange {
  const text = openingTag(source, node.range.start, node.range.end);
  const match = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"[^"]*"|\\x27[^\\x27]*\\x27)').exec(text);
  if (!match) return node.range;
  const start = node.range.start + match.index + match[0].indexOf(name);
  return { start, end: node.range.start + match.index + match[0].length };
}

function signature(node: LocalNode, field: 'params' | 'outputs'): string[] {
  const raw = node.attrs?.[field];
  if (raw === undefined) return [];
  const names = raw.split(',').map(name => name.trim());
  if (names.length > MAX_SIGNATURE) fail('local.budget.macro', node, 'A macro may declare at most 20 ' + field + '.');
  if (new Set(names).size !== names.length || names.some(name => !ARGUMENT_NAME.test(name)
    || name.length > MAX_LOCAL_NAME_LENGTH - (field === 'outputs' ? 'bind-'.length : 0)
    || RESERVED_NAMES.has(name) || (field === 'params' && name === 'macro'))) {
    fail('local.macro.' + field, node, 'Use unique lowercase names in macro ' + field + '.');
  }
  return names;
}

function bindingAttributes(schema: NormalizedComponent | undefined): string[] {
  if (!schema) return [];
  const scalar = kernelValueBinding(schema);
  return [...(scalar ? [scalar.bind] : []), ...kernelSlotBindings(schema).map(slot => slot.bind)];
}

function validLocalName(name: string): boolean {
  return name.length <= MAX_LOCAL_NAME_LENGTH && IDENTIFIER.test(name) && !RESERVED_NAMES.has(name);
}

function walk(nodes: readonly LocalNode[], visit: (node: LocalNode, top: boolean) => void, top = true): void {
  for (const node of nodes) {
    visit(node, top);
    if (node.children) walk(node.children, visit, false);
  }
}

function isLiteral(ast: Ast): boolean {
  return ast.kind === 'literal' || (ast.kind === 'array' && ast.elements.every(isLiteral))
    || (ast.kind === 'unary' && (ast.operator === '-' || ast.operator === '+')
      && ast.operand.kind === 'literal' && typeof ast.operand.value === 'number');
}

function usesRowScope(node: LocalNode, name: string): boolean {
  return (node.name === 'column' && name === 'value')
    || (node.name === 'data-table' && (name === 'key' || name === 'row-align'));
}

/** Expand once before semantic passes. Private keys and argument plans are ordinary compiler declarations. */
export interface LocalMacroExpansion {
  nodes: LocalNode[];
  origins: MacroOrigin[];
  mappings: ReadonlyMap<string, MacroOutputOrigin[]>;
}

interface MacroOrigin {
  range: SourceRange;
  related: readonly LocalDiagnosticRelatedRange[];
}

interface MacroOutputOrigin extends MacroOrigin {
  path: string;
}

export function expandLocalMacros(
  nodes: LocalNode[],
  source: string,
  schemas: ReadonlyMap<string, NormalizedComponent>,
  parsedNodes: number,
  maxNodes: number,
  report: ReportDiagnostic,
): LocalMacroExpansion | null {
  const definitions = new Map<string, Definition>();
  const hoisted: LocalNode[] = [];
  const origins: LocalMacroExpansion['origins'] = [];
  const mappings = new Map<string, MacroOutputOrigin[]>();
  const instantiated = new Set<string>();
  let nodeCount = parsedNodes;
  let instanceCount = 0;
  let expandedText = 0;

  function chargeText(at: SourceRange, text: number): void {
    if ((expandedText += text) > MAX_LOCAL_DOCUMENT_LENGTH) fail('local.budget.macro', at, 'Expanded macro text exceeds the document budget.');
  }

  function charge(at: SourceRange, text: number): void {
    if (++nodeCount > maxNodes) fail('local.budget.macro', at, 'Expanded macro nodes exceed the document budget.');
    chargeText(at, text);
  }

  function collectDefinition(node: LocalNode): void {
    const name = node.attrs?.name ?? '';
    if (!MACRO_NAME.test(name) || name.length > MAX_LOCAL_NAME_LENGTH || definitions.has(name)
      || Object.keys(node.attrs ?? {}).some(key => !['name', 'params', 'outputs'].includes(key))) {
      fail('local.macro.definition', node, 'A macro requires a unique lowercase kebab-case name and a valid signature.');
    }
    if (definitions.size >= MAX_DEFINITIONS) fail('local.budget.macro', node, 'A document may define at most 50 macros.');
    const params = signature(node, 'params');
    const outputs = signature(node, 'outputs');
    const locals = new Set<string>();
    const writable = new Set<string>();
    const calls: LocalNode[] = [];
    const addLocal = (name: string, at: LocalNode, binding: boolean) => {
      if (!validLocalName(name) || params.includes(name)) {
        fail('local.macro.scope', at, 'Invalid local name "' + name + '" in macro "' + node.attrs?.name + '".');
      }
      locals.add(name);
      if (binding) writable.add(name);
    };
    walk(node.children ?? [], (child, top) => {
      if (['macro', 'external', 'theme', 'css', 'javascript'].includes(child.name ?? '')
        || ['authorCss', 'authorJavaScript'].includes(child.type)) {
        fail('local.macro.definition', child, 'This declaration belongs at document level.');
      }
      if (child.name === 'const' || child.name === 'computed') {
        const before = source.lastIndexOf('\n', child.range.start - 1) + 1;
        const after = source.indexOf('\n', child.range.end);
        if (!top || source.slice(before, child.range.start).trim()
          || source.slice(child.range.end, after < 0 ? source.length : after).trim()) {
          fail('local.macro.definition', child, 'Write macro computations on their own line at the top level of the macro body.');
        }
        addLocal(child.attrs?.name ?? '', child, false);
      }
      if (child.name === 'use') {
        calls.push(child);
        for (const [attr, target] of Object.entries(child.attrs ?? {})) {
          if (attr.startsWith('bind-')) addLocal(target, child, true);
        }
      } else {
        for (const bind of bindingAttributes(schemas.get(child.name ?? ''))) {
          if (Object.hasOwn(child.attrs ?? {}, bind)) addLocal(child.attrs![bind], child, true);
        }
      }
    });
    if (outputs.some(output => !writable.has(output))) {
      fail('local.macro.outputs', node, 'Each macro output must name a writable binding.');
    }
    definitions.set(name, { node, name, params, outputs, locals, calls });
  }

  function callDefinition(node: LocalNode): Definition {
    const name = node.attrs?.macro ?? '';
    const definition = definitions.get(name);
    if (!definition) fail('local.macro.use', attributeRange(source, node, 'macro'), 'Unknown macro "' + name + '".');
    const attrs = node.attrs ?? {};
    for (const param of definition.params) {
      if (!Object.hasOwn(attrs, param)) fail('local.macro.use', node, 'Macro "' + name + '" requires parameter "' + param + '".');
    }
    for (const key of Object.keys(attrs)) {
      if (key === 'macro' || definition.params.includes(key) || definition.outputs.some(output => key === 'bind-' + output)) continue;
      fail('local.macro.use', attributeRange(source, node, key), 'Unknown attribute "' + key + '" on macro "' + name + '".');
    }
    return definition;
  }

  function expression(value: string, at: SourceRange, scope?: Instance, row = false, base?: number): string {
    if (!scope && !value.includes(MACRO_SYMBOL_PREFIX)) return value;
    if (value.length > MAX_EXPRESSION_LENGTH) fail('local.budget.macro', at, 'A macro expression exceeds the expression length limit.');
    try {
      let expandedLength = value.length;
      return rewriteExpressionReferences(value, (name, offset) => {
        const range = base === undefined ? at : { start: base + offset, end: base + offset + name.length };
        if (name.startsWith(MACRO_SYMBOL_PREFIX)) fail('local.macro.scope', range, 'Internal macro symbols cannot be written in source.');
        if (!scope || (row && (name === 'item' || name === 'index'))) return name;
        const symbol = scope.symbols.get(name);
        if (!symbol) fail('local.macro.scope', range, 'Name "' + name + '" is outside this macro instance.');
        const added = Math.max(0, symbol.key.length - name.length);
        if (added) {
          expandedLength += added;
          if (expandedLength > MAX_EXPRESSION_LENGTH) fail('local.budget.macro', scope.callRange, 'A macro expression exceeds the expression length limit after expansion.');
          chargeText(scope.callRange, added);
        }
        return symbol.key;
      });
    } catch (error) {
      if (error instanceof LocalExpressionError) return value;
      throw error;
    }
  }

  function template(value: string, at: SourceRange, scope?: Instance, row = false): string {
    let result = '';
    let cursor = 0;
    for (const part of scanInterpolations(value).segments) {
      result += value.slice(cursor, part.start) + expression(part.expression, at, scope, row);
      cursor = part.start + part.expression.length;
    }
    return result + value.slice(cursor);
  }

  function argument(node: LocalNode, param: string, path: string, parent?: Instance): Symbol {
    const raw = node.attrs![param];
    const at = attributeRange(source, node, param);
    let literal: LocalValue | undefined;
    let value: string;
    const parts = scanInterpolations(raw);
    if (parts.segments.length || parts.unterminated.length) {
      const full = fullInterpolation(raw);
      if (!full || parts.segments.length !== 1 || parts.unterminated.length || !full.expression) {
        fail('local.macro.use', at, 'Use plain text or one complete interpolation for "' + param + '".');
      }
      value = expression(full.expression, at, parent);
      try {
        if (value.length > MAX_EXPRESSION_LENGTH) fail('local.budget.macro', at, 'A macro argument exceeds the expression length limit.');
        const ast = new Parser(value).parse();
        if (isLiteral(ast)) literal = compileExpression(value).evaluate({});
        else if (ast.kind === 'reference') {
          const inherited = parent?.symbols.get(full.expression);
          if (inherited?.literal !== undefined) literal = inherited.literal;
        }
      } catch (error) {
        if (!(error instanceof LocalExpressionError)) throw error;
        fail('local.macro.use', at, error.message);
      }
    } else {
      literal = raw;
      value = JSON.stringify(raw);
    }
    const key = MACRO_SYMBOL_PREFIX + path + ':arg:' + param;
    charge(parent?.callRange ?? node.range, value.length);
    const kind = literal === undefined ? 'computed' : 'const';
    hoisted.push({
      type: 'component', name: kind, id: MACRO_NODE_PREFIX + path + ':arg:' + param, range: at,
      attrs: { name: key, value: '{{ ' + value + ' }}' }, children: [],
    });
    return { key, literal, argument: at };
  }

  function expandCall(node: LocalNode, path: string, parent?: Instance): LocalNode[] {
    const origin: LocalDiagnosticRelatedRange[] = [{ role: 'use', range: node.range }];
    const definition = definitions.get(node.attrs?.macro ?? '');
    if (definition) origin.unshift({ role: 'definition', range: definition.node.range });
    const chain = [...origin, ...(parent?.origin ?? [])];
    try {
      if (path.split('.').length > MAX_DEPTH) fail('local.macro.depth', node, 'Macro expansion exceeds eight nesting levels.');
      if (++instanceCount > MAX_INSTANCES) fail('local.budget.macro', node, 'A document may expand at most 200 macro instances.');
      const targetDefinition = callDefinition(node);
      instantiated.add(targetDefinition.name);
      const symbols = new Map<string, Symbol>();
      for (const name of targetDefinition.locals) symbols.set(name, { key: MACRO_SYMBOL_PREFIX + path + ':' + name });
      for (const output of targetDefinition.outputs) {
        const attr = 'bind-' + output;
        if (!Object.hasOwn(node.attrs ?? {}, attr)) continue;
        const target = node.attrs![attr];
        const range = attributeRange(source, node, attr);
        if (!validLocalName(target)) fail('local.macro.output', range, 'Invalid macro output binding "' + target + '".');
        const key = parent?.symbols.get(target)?.key ?? target;
        const origins = mappings.get(key) ?? [];
        origins.push({ path, range, related: chain });
        mappings.set(key, origins);
        symbols.set(output, { key });
      }
      for (const name of targetDefinition.params) {
        const symbol = argument(node, name, path, parent);
        origins.push({ range: symbol.argument!, related: chain });
        symbols.set(name, symbol);
      }
      return expand(targetDefinition.node.children ?? [], { path, symbols, origin: chain, callRange: parent?.callRange ?? node.range, next: 0 });
    } catch (error) {
      if (error instanceof MacroFailure && !error.related.length) error.related = chain;
      throw error;
    }
  }

  let topUse = 0;
  function expand(input: LocalNode[], scope?: Instance): LocalNode[] {
    const result: LocalNode[] = [];
    for (const node of input) {
      if (node.name === 'macro' && node.type === 'component') continue;
      if (node.name === 'use' && node.type === 'component') {
        result.push(...expandCall(node, scope ? scope.path + '.' + ++scope.next : 'm' + ++topUse, scope));
        continue;
      }
      if (scope) {
        let length = node.value?.length ?? 0;
        for (const value of Object.values(node.attrs ?? {})) length += value.length;
        charge(scope.callRange, length);
        origins.push({ range: node.range, related: scope.origin });
      }
      const cloned = scope ? { ...node, id: MACRO_NODE_PREFIX + scope.path + ':' + node.id } : node;
      if (scope) {
        if (node.type === 'heading') cloned.macroUseRange = scope.callRange;
        if (node.type === 'math') {
          scope.mathScope ??= Object.fromEntries([...scope.symbols].map(([name, symbol]) => [name, symbol.key]));
          let length = 0;
          for (const [name, key] of Object.entries(scope.mathScope)) length += name.length + key.length;
          chargeText(scope.callRange, length);
          cloned.macroMathScope = scope.mathScope;
        }
        const attrs = node.attrs ? { ...node.attrs } : undefined;
        const literalAttrs: string[] = [];
        const schema = schemas.get(node.name ?? '');
        const bindAttributes = bindingAttributes(schema);
        const declaration = node.name === 'computed' || node.name === 'const';
        if (attrs) for (const [name, raw] of Object.entries(attrs)) {
          if (bindAttributes.includes(name) || (declaration && name === 'name')) {
            attrs[name] = scope.symbols.get(raw)?.key ?? raw;
          } else if (node.name === 'validation' && name === 'fields') {
            const at = attributeRange(source, node, name);
            attrs[name] = raw.trim().split(/\s+/).map(field => {
              const symbol = scope.symbols.get(field);
              if (!symbol || symbol.argument) fail('local.macro.scope', at, 'Validation field "' + field + '" must be a local writable binding.');
              return symbol.key;
            }).join(' ');
          } else if (raw.includes('{{') && !node.literalAttributes) {
            const at = attributeRange(source, node, name);
            const prop = schema?.props[name];
            if (prop?.static || prop?.dynamic === false) {
              const symbol = scope.symbols.get(fullInterpolation(raw)?.expression ?? '');
              if (!symbol || symbol.literal === undefined || symbol.literal === null
                || typeof symbol.literal !== prop.kind && !(prop.kind === 'enum' && typeof symbol.literal === 'string')) {
                fail('local.macro.static', symbol?.argument ?? at, 'Attribute "' + name + '" requires a static argument of the declared type.');
              }
              const value = String(symbol.literal);
              if (value.includes('{{')) literalAttrs.push(name);
              attrs[name] = value;
            } else {
              attrs[name] = template(raw, at, scope, usesRowScope(node, name));
            }
          }
        }
        if (attrs) cloned.attrs = attrs;
        if (literalAttrs.length) cloned.macroLiteralAttrs = literalAttrs;
        if (node.type === 'interpolation') {
          const value = node.value ?? '';
          const start = source.indexOf(value, node.range.start + 2);
          cloned.value = expression(value, node.range, scope, false, start >= 0 && start + value.length <= node.range.end ? start : undefined);
        }
        if (declaration) {
          hoisted.push(cloned);
          continue;
        }
      }
      if (node.children?.length) {
        const children = expand(node.children, scope);
        result.push(children === node.children ? cloned : { ...cloned, children });
      } else result.push(cloned);
    }
    return result.length === input.length && result.every((node, index) => node === input[index]) ? input : result;
  }

  try {
    walk(nodes, (node, top) => {
      if (node.type === 'interpolation') expression(node.value ?? '', node.range);
      if (!node.literalAttributes) for (const value of Object.values(node.attrs ?? {})) {
        if (value.includes(MACRO_SYMBOL_PREFIX)) template(value, node.range);
      }
      if (node.name !== 'macro' || node.type !== 'component') return;
      if (!top) fail('local.macro.definition', node, 'Macro definitions belong at document level.');
      collectDefinition(node);
    });
    const visiting = new Set<string>();
    const checked = new Set<string>();
    function checkCalls(definition: Definition): void {
      if (checked.has(definition.name)) return;
      visiting.add(definition.name);
      for (const call of definition.calls) {
        try {
          const target = callDefinition(call);
          if (visiting.has(target.name)) fail('local.macro.recursion', call, 'Recursive macro call to "' + target.name + '".');
          checkCalls(target);
        } catch (error) {
          if (error instanceof MacroFailure && error.related.length < 16) {
            error.related.push({ role: 'definition', range: definition.node.range }, { role: 'use', range: call.range });
          }
          throw error;
        }
      }
      visiting.delete(definition.name);
      checked.add(definition.name);
    }
    for (const definition of definitions.values()) checkCalls(definition);
    const result = expand(nodes);
    for (const definition of definitions.values()) {
      if (instantiated.has(definition.name)) continue;
      const names = [...definition.params, ...definition.locals];
      const scope: Instance = {
        path: '', next: 0, callRange: definition.node.range,
        symbols: new Map(names.map(name => [name, { key: name }])),
        origin: [{ role: 'definition', range: definition.node.range }],
      };
      try {
        walk(definition.node.children ?? [], node => {
          if (node.type === 'interpolation') expression(node.value ?? '', node.range, scope);
          if (node.literalAttributes) return;
          for (const [name, raw] of Object.entries(node.attrs ?? {})) {
            if (raw.includes('{{')) template(raw, attributeRange(source, node, name), scope, usesRowScope(node, name));
          }
        });
      } catch (error) {
        if (error instanceof MacroFailure) error.related = [...scope.origin];
        throw error;
      }
    }
    return { nodes: [...result, ...hoisted], origins, mappings };
  } catch (error) {
    if (!(error instanceof MacroFailure)) throw error;
    report(error.code, error.message, error.range.start, error.range.end, undefined, error.related);
    return null;
  }
}

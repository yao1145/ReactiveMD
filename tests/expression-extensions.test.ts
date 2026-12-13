import { describe, expect, it, vi } from 'vitest';
import { compileExpression, compileLocal, createLocalCompileSession, createLocalExpressionHost } from '../src';
import {
  LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL as protocol,
  LOCAL_SDK_VERSION,
  negotiateLocalExpressionExtensions as negotiate,
  type LocalExpressionExtensionOffer, type LocalExpressionFunction,
} from '../src/sdk';

const subtotal: LocalExpressionFunction = {
  name: 'subtotal', version: '1.0.0', parameters: ['number'], result: 'number',
  dependencies: [{ name: 'rate', kind: 'number' }, { name: 'factor', kind: 'number' }],
};
const greet: LocalExpressionFunction = {
  name: 'greet', version: '2.1.0', parameters: ['string', 'number'], result: 'string', dependencies: [],
};
const offer: LocalExpressionExtensionOffer = {
  target: 'expression', protocols: ['future/v2', protocol], sdkRange: '^0.7.0', functions: [subtotal, greet],
};
const contract = negotiate(offer);
const env = { price: 3, rate: 2, factor: 10, secret: 999 };
const kinds = { price: 'number', rate: 'number', factor: 'number' } as const;
const source = 'subtotal(price) + 1';

describe('standalone expression extension protocol', () => {
  it('normalizes sets and resolved SDK versions, retaining ordered parameter types', () => {
    const equivalent = negotiate({
      ...offer, protocols: [protocol], sdkRange: LOCAL_SDK_VERSION,
      functions: [greet, { ...subtotal, dependencies: [...subtotal.dependencies].reverse() }],
    });
    expect(equivalent).toEqual(contract);
    expect(contract.key).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(Object.isFrozen(contract.functions[1].dependencies[0])).toBe(true);
    expect(JSON.parse(JSON.stringify(contract))).toEqual(contract);
    const keys = new Set([contract.key]);
    for (const change of [
      { version: '2.1.1' }, { parameters: ['number', 'string'] }, { result: 'number' },
      { dependencies: [{ name: 'thing', kind: 'string' }] },
      { dependencies: [{ name: 'thing', kind: 'number' }] },
      { dependencies: [{ name: 'other', kind: 'string' }] },
    ] as const) keys.add(negotiate({ ...offer, functions: [subtotal, { ...greet, ...change }] }).key);
    expect(keys.size).toBe(7);
  });

  it('fails closed for unsupported targets, unknown protocols and incompatible SDKs', () => {
    for (const target of ['worker', 'document', 'export', 'precompiled']) {
      expect(() => negotiate({ ...offer, target } as LocalExpressionExtensionOffer)).toThrow(/standalone/);
    }
    for (const protocols of [[], ['future/v2']]) expect(() => negotiate({ ...offer, protocols })).toThrow(/protocol/);
    for (const sdkRange of ['nonsense', '>=999.0.0', '']) expect(() => negotiate({ ...offer, sdkRange })).toThrow(/SDK/);
    expect(() => createLocalExpressionHost({ ...contract, sdkVersion: '999.0.0' })).toThrow(/incompatible/);
    expect(() => createLocalExpressionHost({ ...contract, key: 'unchanged' })).toThrow(/key/);
    expect(() => createLocalExpressionHost({ ...contract, functions: [greet] })).toThrow(/key/);
  });

  it('rejects accessors, hidden executable fields, non-JSON prototypes and sparse arrays without invoking them', () => {
    const callback = vi.fn(() => 'number');
    const getter = Object.defineProperty({ ...subtotal }, 'result', { enumerable: true, get: callback });
    const hidden = Object.defineProperty({ ...subtotal }, 'toJSON', { value: callback });
    const symbol = { ...subtotal, [Symbol('code')]: callback };
    const inherited = Object.assign(Object.create({ injected: true }), subtotal);
    const arrayGetter = Object.defineProperty(['number'], '0', { enumerable: true, get: callback });
    for (const fn of [getter, hidden, symbol, inherited, { ...subtotal, handler: callback },
      { ...subtotal, result: callback }, { ...subtotal, parameters: arrayGetter },
      { ...subtotal, parameters: new Array(1) }]) {
      expect(() => negotiate({ ...offer, functions: [fn] })).toThrow();
      expect(() => createLocalExpressionHost({ ...contract, functions: [fn] })).toThrow();
    }
    expect(() => createLocalExpressionHost(contract, { undeclared: callback })).toThrow();
    expect(() => createLocalExpressionHost(contract, Object.create({ subtotal: callback }))).toThrow();
    expect(callback).not.toHaveBeenCalled();
  });

  it('bounds lists and identifiers; rejects reserved symbols, colliding signatures and duplicate dependencies', () => {
    for (const name of ['pow', 'map', 'item', 'index', 'pi', '__proto__', 'constructor', 'toString', 'bad-id', 'a'.repeat(65)]) {
      expect(() => negotiate({ ...offer, functions: [{ ...subtotal, name }] })).toThrow(/name/);
    }
    expect(() => negotiate({ ...offer, functions: [subtotal, subtotal] })).toThrow(/duplicate/);
    expect(() => negotiate({ ...offer, functions: Array(65).fill(subtotal) })).toThrow(/budget/);
    expect(() => negotiate({ ...offer, functions: [{ ...subtotal, parameters: Array(17).fill('number') }] })).toThrow(/budget/);
    expect(() => negotiate({ ...offer, functions: [{ ...subtotal, dependencies: [...subtotal.dependencies, ...subtotal.dependencies] }] })).toThrow(/duplicate/);
    expect(() => negotiate({ ...offer, functions: Array.from({ length: 64 }, (_, i) => ({
      ...subtotal, name: 'f' + i, dependencies: Array.from({ length: 16 }, (_, j) => ({
        name: 'd'.repeat(60) + j, kind: 'number' as const,
      })),
    })) })).toThrow(/64 KiB/);
  });

  it('uses typed explicit dependencies and host-specific semantics without contaminating ordinary expressions', () => {
    const handler = vi.fn((args, deps) => {
      expect(Object.keys(deps)).toEqual(['factor', 'rate']);
      expect(Object.getPrototypeOf(deps)).toBeNull();
      expect(Object.isFrozen(deps) && Object.isFrozen(args)).toBe(true);
      return args[0] * deps.factor * deps.rate;
    });
    const local = createLocalExpressionHost(structuredClone(contract), { subtotal: handler });
    const other = createLocalExpressionHost(contract, { subtotal: () => 0 });
    const expression = local.compile(source);
    expect(expression.dependencies).toEqual(['price', 'factor', 'rate']);
    expect(expression.inferType(kinds)).toBe('number');
    expect(handler).not.toHaveBeenCalled();
    expect(expression.evaluate(env)).toBe(61);
    expect(other.compile(source).evaluate(env)).toBe(1);
    expect(local.compile('map([1, 2], subtotal(item))').evaluate(env)).toEqual([20, 40]);
    expect(local.compile('false ? subtotal(price) : 4').evaluate({})).toBe(4);
    expect(local.compile('subtotal(rate)').dependencies).toEqual(['rate', 'factor']);
    expect(local.compile('"subtotal(price)"').dependencies).toEqual([]);
    expect(() => compileExpression(source)).toThrow(/Unknown function/);
    expect(() => local.compile('subtotal()')).toThrow(/expects/);
    expect(() => local.compile('greet(2, 1)').inferType({})).toThrow(/requires string/);
    expect(() => expression.inferType({ ...kinds, factor: 'string' })).toThrow(/requires number/);
    expect(() => expression.evaluate({ ...env, price: '3' })).toThrow(/expected number/);
    expect(() => expression.evaluate({ ...env, rate: '2' })).toThrow(/expected number/);
    expect(() => expression.evaluate({ price: 1 })).toThrow(/not declared/);
    expect(() => local.compile('1'.repeat(4001))).toThrow(/limit/);
  });

  it('supports metadata-only analysis, never transferring a handler or falling back to an unrelated builtin', () => {
    const metadata = createLocalExpressionHost(structuredClone(contract));
    const analysis = metadata.compile(source);
    expect(analysis.inferType(kinds)).toBe('number');
    expect(() => analysis.evaluate(env)).toThrow(/no host implementation/);
    expect(() => structuredClone(metadata)).toThrow();
    const session = createLocalCompileSession();
    try {
      const document = '{{ subtotal(1) }}';
      for (const result of [compileLocal(document, { strict: true }), session.compile(document, { strict: true })]) {
        expect(result.ok).toBe(false);
        expect(result.diagnostics.some(d => d.code.endsWith('expression-unknown-function'))).toBe(true);
      }
    } finally { session.dispose(); }
  });

  it('bounds values and catches host errors without exposing them to document code', () => {
    const broken = createLocalExpressionHost(contract, { subtotal: () => { throw new Error('private detail'); } });
    expect(() => broken.compile(source).evaluate(env)).toThrow(/^Host function subtotal failed\.$/);
    for (const value of [Number.NaN, Infinity, 'wrong', 'a'.repeat(100001), Array(10001).fill(1)]) {
      expect(() => createLocalExpressionHost(contract, { subtotal: () => value }).compile(source).evaluate(env)).toThrow();
    }
    expect(compileExpression('sqrt(9)').evaluate({})).toBe(3);
  });

  it('isolates array inputs and returned arrays and enforces element kind', () => {
    const arrays = negotiate({ ...offer, functions: [
      { ...greet, parameters: ['number-array'], result: 'number-array' },
    ] });
    const data = [1, 2];
    const result = [3, 4];
    const host = createLocalExpressionHost(arrays, { greet: ([values]) => {
      expect(values).not.toBe(data);
      expect(Object.isFrozen(values)).toBe(true);
      return result;
    } });
    const expression = host.compile('greet(values)');
    const copy = expression.evaluate({ values: data });
    result[0] = 99;
    expect(copy).toEqual([3, 4]);
    expect(Object.isFrozen(data)).toBe(false);
    expect(() => expression.evaluate({ values: ['a'] })).toThrow(/expected number-array/);
    expect(() => createLocalExpressionHost(arrays, { greet: () => ['a'] }).compile('greet([1])').evaluate({})).toThrow();
  });
});

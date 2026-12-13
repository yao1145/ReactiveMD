import {
  arrayValueProblem,
  isDatasetFunction,
  LocalExpressionError,
  localValueBudgetError,
  MAX_EVAL_DEPTH,
  MAX_EVAL_STEPS,
  MAX_STRING_LENGTH,
  MAX_TRANSFORM_ITERATIONS,
  MAX_TRANSFORM_STAGE_WORK,
  MAX_TRANSFORM_WORK,
} from './values';
import { MAX_LOCAL_VALUE_CHARACTERS } from '../../../contracts/limits';
import { datasetName, isMacroArgument } from './internal-names';
import type { TransformStage } from './transform-budget';
import type { LocalValue, LocalValueKind } from '../../types';
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatScientific,
  LocalFunctionError,
} from './formatting';
import type { Ast } from './syntax';
import { selectDataset } from '../dataset';
import { literalKind } from './inference';
import { countLocalCodePoints } from '../../source/source-context';
import { averageNumberArray, maxNumberArray, minNumberArray, rangeNumbers, sumNumberArray } from './collection-functions';
import {
  addDates,
  compareDates,
  diffDates,
  endsWithText,
  formatCalendarDate,
  joinValues,
  lowerText,
  parseNumberText,
  replaceLiteral,
  sliceCodePoints,
  splitText,
  startsWithText,
  trimText,
  upperText,
} from './data-functions';

/**
 * Per-evaluation counters. `steps` restarts for each condition, projection or
 * key evaluation; the transform counters are shared by every transform in the
 * expression. Work and stage charges only accrue while `active` is set, which
 * happens exclusively inside transform calls, so ordinary expressions keep
 * their existing budget behavior.
 */
interface Budget {
  steps: number;
  transformWork: number;
  iterations: number;
  active: boolean;
  stage: TransformStage | null;
}

/** Names bound by a transform's iteration scope. */
const ITERATION_NAMES = ['item', 'index'] as const;

function fail(message: string, offset: number, code = 'expression-eval'): never {
  throw new LocalExpressionError(code, message, offset);
}

/**
 * Bill one array scan: one work unit per element plus the UTF-16 code units of
 * its string members. Called before validation and after result construction.
 */
function chargeValueScan(budget: Budget, value: readonly LocalValue[], offset: number): void {
  let characters = 0;
  for (const item of value) {
    if (typeof item === 'string') characters += item.length;
  }
  chargeTransformWork(budget, value.length + characters, offset);
}

function chargeTransformWork(budget: Budget, units: number, offset: number): void {
  if (!budget.active || units <= 0) return;
  budget.transformWork += units;
  if (budget.transformWork > MAX_TRANSFORM_WORK) {
    throw new LocalExpressionError(
      'local.budget.transform',
      'Array transform work exceeded the expression limit.',
      offset,
    );
  }
  if (budget.stage) {
    budget.stage.work += units;
    if (budget.stage.work > MAX_TRANSFORM_STAGE_WORK) {
      throw new LocalExpressionError(
        'local.budget.transform',
        'Array transform work exceeded the stage limit.',
        offset,
      );
    }
  }
}

function checkEnv(env: Record<string, LocalValue>): void {
  if (env === null || typeof env !== 'object' || Array.isArray(env)) {
    throw new LocalExpressionError('expression-value', 'Expression environment must be an object.', 0);
  }
}

function checkValue(value: unknown, name: string, offset: number): LocalValue {
  if (value === null) return null;
  if (typeof value === 'string') {
    const budget = localValueBudgetError(value);
    if (budget) {
      throw new LocalExpressionError('expression-budget', `Variable "${name}": ${budget}`, offset);
    }
    return value;
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new LocalExpressionError('expression-value', `Variable "${name}" must be a finite number.`, offset);
    }
    return value;
  }
  if (Array.isArray(value)) {
    const problem = arrayValueProblem(value);
    if (problem) {
      throw new LocalExpressionError(problem.code, `Variable "${name}": ${problem.message}`, offset);
    }
    return value as LocalValue;
  }
  throw new LocalExpressionError('expression-value', `Variable "${name}" has an invalid value type.`, offset);
}

/**
 * Own-property lookup along the prototype chain, stopping at `Object.prototype`
 * so inherited object members never count as bindings. Transform iteration
 * scopes are `Object.create(env)` objects whose `item` and `index` are own
 * properties; outer bindings stay reachable without copying the environment,
 * so outer getters remain lazy.
 */
function hasBinding(env: Record<string, LocalValue>, name: string): boolean {
  let current: object | null = env;
  while (current !== null && current !== Object.prototype) {
    if (Object.prototype.hasOwnProperty.call(current, name)) return true;
    current = Object.getPrototypeOf(current) as object | null;
  }
  return false;
}

// A lazy argument can first be read during a render or a transaction.
let macroArgumentStage: TransformStage | null = null;

export function currentMacroArgumentStage(): TransformStage | null {
  return macroArgumentStage;
}

function readMacroArgument(env: Record<string, LocalValue>, name: string, stage: TransformStage | null): LocalValue {
  const previousStage = macroArgumentStage;
  macroArgumentStage = stage;
  try {
    return env[name];
  } finally {
    macroArgumentStage = previousStage;
  }
}

function readVariable(
  env: Record<string, LocalValue>,
  name: string,
  offset: number,
  budget: Budget,
): LocalValue {
  checkEnv(env);
  if (!hasBinding(env, name)) {
    fail(`Variable "${name}" is not declared.`, offset, 'expression-unknown-name');
  }
  const value = isMacroArgument(name) ? readMacroArgument(env, name, budget.stage) : env[name];
  // Reading a value costs its size before `checkValue` scans it.
  if (typeof value === 'string') chargeTransformWork(budget, value.length, offset);
  else if (Array.isArray(value)) chargeTransformWork(budget, value.length, offset);
  return checkValue(value, name, offset);
}

function requireNumber(value: LocalValue, offset: number, message = 'Expected a number'): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${message}.`, offset, 'expression-type');
  }
  return value;
}

function requireBoolean(value: LocalValue, offset: number, message = 'Expected a boolean'): boolean {
  if (typeof value !== 'boolean') fail(`${message}.`, offset, 'expression-type');
  return value;
}

function requireString(value: LocalValue, offset: number, message = 'Expected a string'): string {
  if (typeof value !== 'string') fail(`${message}.`, offset, 'expression-type');
  return value;
}

/** Numeric aggregates accept only homogeneous, finite numeric arrays. */
function requireNumberArray(value: LocalValue, offset: number, message: string, budget: Budget): number[] {
  if (!Array.isArray(value)) fail(`${message}.`, offset, 'expression-type');
  chargeTransformWork(budget, value.length, offset);
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      fail(`${message}.`, offset, 'expression-type');
    }
  }
  return value as number[];
}

/** Array-literal results share the environment array shape rules. */
function arrayLiteralValue(elements: LocalValue[], offset: number): LocalValue {
  const problem = arrayValueProblem(elements);
  if (problem) fail(problem.message, offset, problem.code);
  return elements as string[] | number[];
}

/**
 * Run a formatting or data helper and translate its failure into an expression
 * error at the call site. The helpers do not know source offsets.
 */
function runLocalFunction<T>(offset: number, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof LocalFunctionError) {
      throw new LocalExpressionError(error.code, error.message, offset);
    }
    throw error;
  }
}

function finiteResult(value: number, offset: number): number {
  if (Number.isNaN(value)) fail('The result is undefined.', offset, 'expression-domain');
  if (!Number.isFinite(value)) fail('The result is not a finite number.', offset, 'expression-number');
  return value;
}

/** Numeric rounding with `Math.round` tie behavior at the requested decimals. */
function roundToDigits(value: number, digits: number, offset: number): number {
  if (!Number.isInteger(digits) || digits < 0 || digits > 20) {
    fail('Function round digits must be an integer from 0 to 20.', offset, 'expression-domain');
  }
  const factor = 10 ** digits;
  // At this magnitude the requested fractional digits are below the value's
  // precision; scaling would only lose digits.
  if (Math.abs(value) >= Number.MAX_SAFE_INTEGER / factor) return value;
  const scaled = value * factor;
  if (!Number.isFinite(scaled)) return value;
  return Math.round(scaled) / factor;
}

/**
 * Compare by Unicode code point, matching `String.prototype.codePointAt`
 * order. Every examined code point is charged as its UTF-16 width so string
 * comparisons inside transforms are billed by the characters actually read.
 */
function compareStrings(left: string, right: string, budget: Budget, offset: number): number {
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftCode = left.codePointAt(leftIndex) as number;
    const rightCode = right.codePointAt(rightIndex) as number;
    const leftWidth = leftCode > 0xffff ? 2 : 1;
    const rightWidth = rightCode > 0xffff ? 2 : 1;
    chargeTransformWork(budget, leftWidth + rightWidth, offset);
    if (leftCode !== rightCode) return leftCode < rightCode ? -1 : 1;
    leftIndex += leftWidth;
    rightIndex += rightWidth;
  }
  const leftRemaining = left.length - leftIndex;
  const rightRemaining = right.length - rightIndex;
  if (leftRemaining === rightRemaining) return 0;
  return leftRemaining < rightRemaining ? -1 : 1;
}

function deepEqual(left: LocalValue, right: LocalValue): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] !== right[i]) return false;
    }
    return true;
  }
  return false;
}

type TransformCall = Extract<Ast, { kind: 'call' }>;

/**
 * Validate a transform source: a homogeneous string or finite numeric array.
 * Shape problems become `local.transform.source` at the argument; budget
 * overflow keeps its expression-budget code.
 */
function transformSource(value: LocalValue, call: TransformCall, budget: Budget): string[] | number[] {
  if (!Array.isArray(value)) {
    throw new LocalExpressionError(
      'local.transform.source',
      `Function ${call.name} requires a string or numeric array.`,
      call.args[0].start,
    );
  }
  chargeValueScan(budget, value, call.args[0].start);
  const problem = arrayValueProblem(value);
  if (problem) {
    throw new LocalExpressionError(
      problem.code === 'expression-budget' ? 'expression-budget' : 'local.transform.source',
      problem.message,
      call.args[0].start,
    );
  }
  return value as string[] | number[];
}

/**
 * Iteration scope: an object whose prototype is the call-site environment and
 * whose own `item`/`index` change per element. The environment is never copied,
 * so getters on outer bindings stay lazy and nested transforms can read an
 * outer `item` through the prototype chain.
 */
function iterationScope(env: Record<string, LocalValue>): Record<string, LocalValue> {
  const scope = Object.create(env) as Record<string, LocalValue>;
  for (const name of ITERATION_NAMES) {
    Object.defineProperty(scope, name, {
      value: undefined,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return scope;
}

function countIteration(budget: Budget, offset: number): void {
  budget.iterations += 1;
  if (budget.iterations > MAX_TRANSFORM_ITERATIONS) {
    throw new LocalExpressionError(
      'local.budget.transform',
      'Array transforms exceeded the iteration limit.',
      offset,
    );
  }
}

/**
 * Evaluate one condition, projection or key with a fresh step counter while
 * work, iterations and stage stay shared and the depth keeps counting.
 */
function evalCallback(
  callback: Ast,
  scope: Record<string, LocalValue>,
  budget: Budget,
  depth: number,
): LocalValue {
  const outerSteps = budget.steps;
  budget.steps = 0;
  try {
    return evalNode(callback, scope, budget, depth);
  } finally {
    budget.steps = outerSteps;
  }
}

/** Freeze a validated transform result; results are always fresh arrays. */
function transformResult(values: (string | number)[], offset: number, budget: Budget): LocalValue {
  chargeValueScan(budget, values, offset);
  const problem = arrayValueProblem(values);
  if (problem) fail(problem.message, offset, problem.code);
  return Object.freeze(values) as unknown as LocalValue;
}

function transformProjectionProblem(offset: number): never {
  throw new LocalExpressionError(
    'local.transform.projection',
    'Function map requires string or finite number projections of one type.',
    offset,
  );
}

function transformKeyProblem(offset: number): never {
  throw new LocalExpressionError(
    'local.transform.key',
    'Function sortBy requires string or finite number keys of one type.',
    offset,
  );
}

/**
 * Bottom-up stable merge sort over source indexes. Widths double from 1 and
 * adjacent [left, mid) and [mid, right) runs merge left to right; equal keys
 * take the left run, and `desc` negates only non-zero comparisons so ties keep
 * source order in both directions.
 */
function sortIndexes(
  count: number,
  keys: readonly (string | number)[],
  direction: 'asc' | 'desc',
  budget: Budget,
  offset: number,
): number[] {
  const order: number[] = new Array(count);
  const buffer: number[] = new Array(count);
  for (let index = 0; index < count; index += 1) order[index] = index;
  for (let width = 1; width < count; width *= 2) {
    for (let left = 0; left < count; left += width * 2) {
      const middle = Math.min(left + width, count);
      const right = Math.min(left + width * 2, count);
      if (middle >= right) continue;
      let leftIndex = left;
      let rightIndex = middle;
      let out = left;
      while (leftIndex < middle && rightIndex < right) {
        chargeTransformWork(budget, 1, offset);
        const leftKey = keys[order[leftIndex]];
        const rightKey = keys[order[rightIndex]];
        const comparison = typeof leftKey === 'string'
          ? compareStrings(leftKey, rightKey as string, budget, offset)
          : leftKey === rightKey
            ? 0
            : leftKey < (rightKey as number) ? -1 : 1;
        const ordered = direction === 'desc' && comparison !== 0 ? -comparison : comparison;
        buffer[out] = ordered <= 0 ? order[leftIndex++] : order[rightIndex++];
        out += 1;
      }
      while (leftIndex < middle) {
        buffer[out] = order[leftIndex++];
        out += 1;
      }
      while (rightIndex < right) {
        buffer[out] = order[rightIndex++];
        out += 1;
      }
      for (let index = left; index < right; index += 1) order[index] = buffer[index];
    }
  }
  return order;
}

function evalSortBy(
  call: TransformCall,
  source: string[] | number[],
  scope: Record<string, LocalValue>,
  budget: Budget,
  depth: number,
): LocalValue {
  const orderAst = call.args[2];
  let direction: 'asc' | 'desc' = 'asc';
  if (orderAst !== undefined) {
    if (orderAst.kind !== 'literal' || (orderAst.value !== 'asc' && orderAst.value !== 'desc')) {
      throw new LocalExpressionError(
        'local.transform.order',
        "Function sortBy requires the literal order 'asc' or 'desc'.",
        orderAst.start,
      );
    }
    direction = orderAst.value;
  }

  const callback = call.args[1];
  const keys: (string | number)[] = [];
  let keyKind: 'string' | 'number' | null = null;
  let keyCharacters = 0;
  for (let index = 0; index < source.length; index += 1) {
    countIteration(budget, call.start);
    scope.item = source[index];
    scope.index = index;
    const key = evalCallback(callback, scope, budget, depth + 1);
    if (typeof key === 'string') {
      if (keyKind === 'number') transformKeyProblem(callback.start);
      keyKind = 'string';
      // Temporary sort keys share the string-array character budget.
      keyCharacters += key.length;
      if (keyCharacters > MAX_LOCAL_VALUE_CHARACTERS) {
        throw new LocalExpressionError(
          'local.budget.transform',
          'Sort keys exceed the temporary key character limit.',
          call.start,
        );
      }
      chargeTransformWork(budget, key.length, call.start);
    } else if (typeof key === 'number' && Number.isFinite(key)) {
      if (keyKind === 'string') transformKeyProblem(callback.start);
      keyKind = 'number';
    } else {
      transformKeyProblem(callback.start);
    }
    keys.push(key);
  }

  const order = sortIndexes(source.length, keys, direction, budget, call.start);
  const sorted: (string | number)[] = new Array(source.length);
  for (let index = 0; index < source.length; index += 1) {
    sorted[index] = source[order[index]];
  }
  return transformResult(sorted, call.start, budget);
}

/**
 * Shared shape of the three array transforms: evaluate the source once at the
 * call site, then evaluate the callback per element in the iteration scope.
 * Nested transforms keep the same counters and the active flag.
 */
function evalTransform(
  call: TransformCall,
  env: Record<string, LocalValue>,
  budget: Budget,
  depth: number,
): LocalValue {
  const previousActive = budget.active;
  budget.active = true;
  try {
    checkEnv(env);
    const source = transformSource(evalNode(call.args[0], env, budget, depth + 1), call, budget);
    if (source.length === 0) return Object.freeze([]) as unknown as LocalValue;
    const scope = iterationScope(env);
    const callback = call.args[1];
    if (call.name === 'filter') {
      const kept: (string | number)[] = [];
      for (let index = 0; index < source.length; index += 1) {
        countIteration(budget, call.start);
        scope.item = source[index];
        scope.index = index;
        const keep = evalCallback(callback, scope, budget, depth + 1);
        if (typeof keep !== 'boolean') {
          throw new LocalExpressionError(
            'local.transform.predicate',
            'Function filter requires a boolean condition.',
            callback.start,
          );
        }
        if (keep) kept.push(source[index]);
      }
      return transformResult(kept, call.start, budget);
    }
    if (call.name === 'map') {
      let kind: 'string' | 'number' | null = null;
      const mapped: (string | number)[] = [];
      for (let index = 0; index < source.length; index += 1) {
        countIteration(budget, call.start);
        scope.item = source[index];
        scope.index = index;
        const projected = evalCallback(callback, scope, budget, depth + 1);
        if (typeof projected === 'string') {
          if (kind === 'number') transformProjectionProblem(callback.start);
          kind = 'string';
        } else if (typeof projected === 'number' && Number.isFinite(projected)) {
          if (kind === 'string') transformProjectionProblem(callback.start);
          kind = 'number';
        } else {
          transformProjectionProblem(callback.start);
        }
        mapped.push(projected);
      }
      return transformResult(mapped, call.start, budget);
    }
    return evalSortBy(call, source, scope, budget, depth);
  } finally {
    budget.active = previousActive;
  }
}

export function evalAst(
  ast: Ast,
  env: Record<string, LocalValue>,
  stage?: TransformStage,
): LocalValue {
  return evalNode(
    ast,
    env,
    { steps: 0, transformWork: 0, iterations: 0, active: false, stage: stage ?? null },
    1,
  );
}

// checkValue has already bounded and verified array homogeneity. Keep both
// the caller's arrays and the host's returned arrays out of the other side.
function functionValue(value: LocalValue, kind: LocalValueKind, name: string, offset: number): LocalValue {
  if (Array.isArray(value)) {
    if (kind !== 'array' && kind !== 'number-array'
      || value.length && typeof value[0] !== (kind === 'number-array' ? 'number' : 'string')) {
      fail(`Function ${name} expected ${kind}.`, offset, 'expression-type');
    }
    const copy = value.slice();
    Object.freeze(copy);
    return copy;
  }
  if (literalKind(value) !== kind) fail(`Function ${name} expected ${kind}.`, offset, 'expression-type');
  return value;
}

function evalNode(
  ast: Ast,
  env: Record<string, LocalValue>,
  budget: Budget,
  depth: number,
): LocalValue {
  budget.steps += 1;
  if (budget.steps > MAX_EVAL_STEPS) {
    fail('Expression evaluation exceeded the step limit.', ast.start, 'expression-budget');
  }
  if (depth > MAX_EVAL_DEPTH) {
    fail('Expression evaluation is nested too deeply.', ast.start, 'expression-budget');
  }
  chargeTransformWork(budget, 1, ast.start);

  switch (ast.kind) {
    case 'literal':
      return ast.value;
    case 'reference':
      return readVariable(env, ast.name, ast.start, budget);
    case 'unary': {
      const value = evalNode(ast.operand, env, budget, depth + 1);
      if (ast.operator === '!') {
        return !requireBoolean(value, ast.start, 'Logical not requires a boolean');
      }
      const number = requireNumber(value, ast.start, `Unary ${ast.operator} requires a number`);
      return finiteResult(ast.operator === '-' ? -number : number, ast.start);
    }
    case 'binary': {
      if (ast.operator === '&&' || ast.operator === '||') {
        const left = requireBoolean(
          evalNode(ast.left, env, budget, depth + 1),
          ast.start,
          'Logical operators require booleans',
        );
        if (ast.operator === '&&' && !left) return false;
        if (ast.operator === '||' && left) return true;
        return requireBoolean(
          evalNode(ast.right, env, budget, depth + 1),
          ast.start,
          'Logical operators require booleans',
        );
      }

      if (ast.operator === '??') {
        const left = evalNode(ast.left, env, budget, depth + 1);
        if (left !== null) return left;
        return evalNode(ast.right, env, budget, depth + 1);
      }

      const left = evalNode(ast.left, env, budget, depth + 1);
      const right = evalNode(ast.right, env, budget, depth + 1);
      switch (ast.operator) {
        case '+':
          if (typeof left === 'number' && typeof right === 'number') {
            return finiteResult(left + right, ast.start);
          }
          if (typeof left === 'string' && typeof right === 'string') {
            const resultLength = left.length + right.length;
            chargeTransformWork(budget, resultLength, ast.start);
            if (resultLength > MAX_STRING_LENGTH) {
              fail('String result exceeds the length limit.', ast.start, 'expression-budget');
            }
            return left + right;
          }
          fail('Operator "+" requires two numbers or two strings.', ast.start, 'expression-type');
        case '-':
        case '*':
        case '/':
        case '%': {
          const a = requireNumber(left, ast.start, `Operator "${ast.operator}" requires a number`);
          const b = requireNumber(right, ast.start, `Operator "${ast.operator}" requires a number`);
          if ((ast.operator === '/' || ast.operator === '%') && b === 0) {
            fail('Division by zero.', ast.start, 'expression-divide-by-zero');
          }
          const value =
            ast.operator === '-' ? a - b :
            ast.operator === '*' ? a * b :
            ast.operator === '/' ? a / b :
            a % b;
          return finiteResult(value, ast.start);
        }
        case '==':
        case '!=': {
          const leftKind = literalKind(left);
          const rightKind = literalKind(right);
          if (leftKind !== rightKind && leftKind !== 'null' && rightKind !== 'null') {
            fail('Equality comparison requires matching types.', ast.start, 'expression-type');
          }
          const equal = deepEqual(left, right);
          return ast.operator === '==' ? equal : !equal;
        }
        case '<':
        case '<=':
        case '>':
        case '>=': {
          let comparison: number;
          if (typeof left === 'number' && typeof right === 'number') {
            comparison = left === right ? 0 : left < right ? -1 : 1;
          } else if (typeof left === 'string' && typeof right === 'string') {
            comparison = compareStrings(left, right, budget, ast.start);
          } else {
            fail(`Comparison operator "${ast.operator}" requires two numbers or two strings.`, ast.start, 'expression-type');
          }
          if (ast.operator === '<') return comparison < 0;
          if (ast.operator === '<=') return comparison <= 0;
          if (ast.operator === '>') return comparison > 0;
          return comparison >= 0;
        }
      }
      break;
    }
    case 'conditional': {
      const test = requireBoolean(
        evalNode(ast.test, env, budget, depth + 1),
        ast.start,
        'Conditional test must be a boolean',
      );
      return evalNode(test ? ast.consequent : ast.alternate, env, budget, depth + 1);
    }
    case 'array': {
      const elements: LocalValue[] = [];
      // Charge the allocation before building it.
      chargeTransformWork(budget, ast.elements.length, ast.start);
      for (const element of ast.elements) {
        elements.push(evalNode(element, env, budget, depth + 1));
      }
      return arrayLiteralValue(elements, ast.start);
    }
    case 'index': {
      chargeTransformWork(budget, 1, ast.start);
      const target = evalNode(ast.target, env, budget, depth + 1);
      const index = requireNumber(
        evalNode(ast.index, env, budget, depth + 1),
        ast.start,
        'Array index must be a number',
      );
      if (!Number.isSafeInteger(index)) {
        fail('Array index must be a finite integer.', ast.start, 'expression-index');
      }
      if (!Array.isArray(target)) {
        fail('Index access requires an array.', ast.start, 'expression-type');
      }
      if (index < 0 || index >= target.length) return null;
      return target[index];
    }
    case 'extension': {
      const { signature, handler } = ast.fn;
      const { name, parameters, dependencies, result } = signature;
      if (!handler) fail(`Function ${name} has no host implementation.`, ast.start, 'expression-unavailable');
      const args = ast.args.map((arg, i) =>
        functionValue(evalNode(arg, env, budget, depth + 1), parameters[i], name, arg.start));
      const declared: Record<string, LocalValue> = Object.create(null);
      for (const dep of dependencies) {
        if (++budget.steps > MAX_EVAL_STEPS) fail('Expression evaluation exceeded the step limit.', ast.start, 'expression-budget');
        declared[dep.name] = functionValue(readVariable(env, dep.name, ast.start, budget), dep.kind, name, ast.start);
      }
      let returned: unknown;
      try {
        returned = handler(Object.freeze(args), Object.freeze(declared));
      } catch {
        fail(`Host function ${name} failed.`, ast.start, 'expression-function');
      }
      const checked = checkValue(returned, name, ast.start);
      if (typeof checked === 'string') chargeTransformWork(budget, checked.length, ast.start);
      else if (Array.isArray(checked) && budget.active) chargeValueScan(budget, checked, ast.start);
      return functionValue(checked, result, name, ast.start);
    }
    case 'call': {
      if (isDatasetFunction(ast.name)) {
        const reference = ast.args[0];
        if (reference.kind !== 'reference' || !hasBinding(env, reference.name)) {
          const name = reference.kind === 'reference' ? datasetName(reference.name) : '';
          fail(`Dataset "${name ?? ''}" is not declared.`, reference.start, 'expression-unknown-name');
        }
        const values = env[reference.name];
        if (!Array.isArray(values)) fail(`Function ${ast.name} requires a dataset.`, reference.start, 'expression-type');
        const selector = evalNode(ast.args[1], env, budget, depth + 1);
        if (typeof selector !== 'string' && typeof selector !== 'number') {
          fail(`Function ${ast.name} requires a numeric or string selector.`, ast.args[1].start, 'expression-type');
        }
        const column = ast.args[2] ? evalNode(ast.args[2], env, budget, depth + 1) : undefined;
        if (column !== undefined && typeof column !== 'string' && typeof column !== 'number') {
          fail('Function lookup requires a numeric or string selector.', ast.args[2].start, 'expression-type');
        }
        const value = selectDataset(values, ast.name, selector, column, units => chargeTransformWork(budget, units, ast.start));
        if (Array.isArray(value) && budget.active) chargeValueScan(budget, value, ast.start);
        return checkValue(value, ast.name, ast.start);
      }
      // Transforms evaluate their arguments themselves: the callback runs in
      // an iteration scope and only the source uses call-site evaluation.
      if (ast.name === 'filter' || ast.name === 'map' || ast.name === 'sortBy') {
        return evalTransform(ast, env, budget, depth);
      }
      const args = ast.args.map((arg) => evalNode(arg, env, budget, depth + 1));
      switch (ast.name) {
        case 'abs':
        case 'sqrt':
        case 'floor':
        case 'ceil':
        case 'sin':
        case 'cos':
        case 'tan':
        case 'asin':
        case 'acos':
        case 'atan':
        case 'exp':
        case 'log': {
          const value = requireNumber(args[0], ast.start, `Function ${ast.name} requires a number`);
          if (ast.name === 'sqrt' && value < 0) fail('sqrt requires a non-negative argument.', ast.start, 'expression-domain');
          if (ast.name === 'log' && value <= 0) fail('log requires a positive argument.', ast.start, 'expression-domain');
          if ((ast.name === 'asin' || ast.name === 'acos') && (value < -1 || value > 1)) {
            fail(`${ast.name} requires an argument between -1 and 1.`, ast.start, 'expression-domain');
          }
          let result: number;
          switch (ast.name) {
            case 'abs': result = Math.abs(value); break;
            case 'sqrt': result = Math.sqrt(value); break;
            case 'floor': result = Math.floor(value); break;
            case 'ceil': result = Math.ceil(value); break;
            case 'sin': result = Math.sin(value); break;
            case 'cos': result = Math.cos(value); break;
            case 'tan': result = Math.tan(value); break;
            case 'asin': result = Math.asin(value); break;
            case 'acos': result = Math.acos(value); break;
            case 'atan': result = Math.atan(value); break;
            case 'exp': result = Math.exp(value); break;
            default: result = Math.log(value); break;
          }
          return finiteResult(result, ast.start);
        }
        case 'round': {
          const value = requireNumber(args[0], ast.start, 'Function round requires a number');
          if (args[1] === undefined) return finiteResult(Math.round(value), ast.start);
          const digits = requireNumber(args[1], ast.start, 'Function round requires numeric fraction digits');
          return roundToDigits(value, digits, ast.start);
        }
        case 'min':
        case 'max': {
          let result = requireNumber(args[0], ast.start, `Function ${ast.name} requires a number`);
          for (let i = 1; i < args.length; i += 1) {
            const value = requireNumber(args[i], ast.start, `Function ${ast.name} requires a number`);
            result = ast.name === 'min' ? Math.min(result, value) : Math.max(result, value);
          }
          return finiteResult(result, ast.start);
        }
        case 'pow': {
          const base = requireNumber(args[0], ast.start, 'Function pow requires a number');
          const exponent = requireNumber(args[1], ast.start, 'Function pow requires a number');
          return finiteResult(Math.pow(base, exponent), ast.start);
        }
        case 'clamp': {
          const value = requireNumber(args[0], ast.start, 'Function clamp requires a number');
          const lower = requireNumber(args[1], ast.start, 'Function clamp requires a number');
          const upper = requireNumber(args[2], ast.start, 'Function clamp requires a number');
          if (lower > upper) fail('clamp lower bound cannot exceed upper bound.', ast.start, 'expression-domain');
          return finiteResult(Math.min(upper, Math.max(lower, value)), ast.start);
        }
        case 'len': {
          const value = args[0];
          if (typeof value === 'string') return countLocalCodePoints(value);
          if (Array.isArray(value)) return value.length;
          fail('Function len requires a string or array.', ast.start, 'expression-type');
        }
        case 'contains': {
          const haystack = args[0];
          const needle = args[1];
          if (typeof haystack === 'string') {
            chargeTransformWork(budget, haystack.length, ast.start);
            return haystack.includes(
              requireString(needle, ast.start, 'Function contains requires a string member'),
            );
          }
          if (Array.isArray(haystack)) {
            chargeTransformWork(budget, haystack.length, ast.start);
            if (typeof needle === 'string') {
              for (const item of haystack) {
                if (typeof item !== 'string') {
                  fail('Function contains requires a string member for a string array.', ast.start, 'expression-type');
                }
              }
              return (haystack as string[]).includes(needle);
            }
            if (typeof needle === 'number' && Number.isFinite(needle)) {
              for (const item of haystack) {
                if (typeof item !== 'number') {
                  fail('Function contains requires a numeric member for a numeric array.', ast.start, 'expression-type');
                }
              }
              return (haystack as number[]).includes(needle);
            }
            fail('Function contains requires a string or numeric member.', ast.start, 'expression-type');
          }
          fail('Function contains requires a string or array.', ast.start, 'expression-type');
        }
        case 'number':
          return runLocalFunction(ast.start, () =>
            parseNumberText(requireString(args[0], ast.start, 'Function number requires a string')));
        case 'string': {
          const value = args[0];
          if (value === null) return '';
          if (typeof value === 'string') return value;
          if (typeof value === 'boolean') return value ? 'true' : 'false';
          if (typeof value === 'number' && Number.isFinite(value)) return String(value);
          return fail('Function string requires a string, number, boolean or null.', ast.start, 'expression-type');
        }
        case 'join': {
          const values = args[0];
          if (!Array.isArray(values)) {
            fail('Function join requires a string or numeric array.', ast.start, 'expression-type');
          }
          const separator = args[1] === undefined
            ? ','
            : requireString(args[1], ast.start, 'Function join requires a string separator');
          let totalCharacters = separator.length * Math.max(0, values.length - 1);
          for (const item of values) {
            if (typeof item === 'string') totalCharacters += item.length;
            else if (typeof item === 'number' && Number.isFinite(item)) totalCharacters += String(item).length;
          }
          chargeTransformWork(budget, totalCharacters, ast.start);
          return runLocalFunction(ast.start, () => joinValues(values, separator));
        }
        case 'split': {
          const text = requireString(args[0], ast.start, 'Function split requires a string');
          const separator = requireString(args[1], ast.start, 'Function split requires a string separator');
          chargeTransformWork(budget, text.length, ast.start);
          return arrayLiteralValue(runLocalFunction(ast.start, () => splitText(text, separator)), ast.start);
        }
        case 'range': {
          const start = requireNumber(args[0], ast.start, 'Function range requires numbers');
          const end = requireNumber(args[1], ast.start, 'Function range requires numbers');
          const step = args[2] === undefined
            ? 1
            : requireNumber(args[2], ast.start, 'Function range requires numbers');
          const values = runLocalFunction(ast.start, () => rangeNumbers(start, end, step));
          chargeTransformWork(budget, values.length, ast.start);
          return arrayLiteralValue(values, ast.start);
        }
        case 'sum': {
          const values = requireNumberArray(args[0], ast.start, 'Function sum requires a numeric array', budget);
          return runLocalFunction(ast.start, () => sumNumberArray(values));
        }
        case 'average': {
          const values = requireNumberArray(args[0], ast.start, 'Function average requires a numeric array', budget);
          return runLocalFunction(ast.start, () => averageNumberArray(values));
        }
        case 'minOf': {
          const values = requireNumberArray(args[0], ast.start, 'Function minOf requires a numeric array', budget);
          return runLocalFunction(ast.start, () => minNumberArray(values));
        }
        case 'maxOf': {
          const values = requireNumberArray(args[0], ast.start, 'Function maxOf requires a numeric array', budget);
          return runLocalFunction(ast.start, () => maxNumberArray(values));
        }
        case 'formatNumber': {
          const value = args[0] === null
            ? null
            : requireNumber(args[0], ast.start, 'Function formatNumber requires a number or null');
          const digits = args[1] === undefined
            ? 2
            : requireNumber(args[1], ast.start, 'Function formatNumber requires numeric fraction digits');
          const locale = args[2] === undefined
            ? 'en-US'
            : requireString(args[2], ast.start, 'Function formatNumber requires a string locale');
          const grouping = args[3] === undefined
            ? true
            : requireBoolean(args[3], ast.start, 'Function formatNumber requires a boolean grouping flag');
          return runLocalFunction(ast.start, () => formatNumber(value, digits, locale, grouping));
        }
        case 'formatPercent': {
          const value = args[0] === null
            ? null
            : requireNumber(args[0], ast.start, 'Function formatPercent requires a number or null');
          const digits = args[1] === undefined
            ? 0
            : requireNumber(args[1], ast.start, 'Function formatPercent requires numeric fraction digits');
          const locale = args[2] === undefined
            ? 'en-US'
            : requireString(args[2], ast.start, 'Function formatPercent requires a string locale');
          return runLocalFunction(ast.start, () => formatPercent(value, digits, locale));
        }
        case 'formatScientific': {
          const value = args[0] === null
            ? null
            : requireNumber(args[0], ast.start, 'Function formatScientific requires a number or null');
          const digits = args[1] === undefined
            ? 2
            : requireNumber(args[1], ast.start, 'Function formatScientific requires numeric fraction digits');
          const locale = args[2] === undefined
            ? 'en-US'
            : requireString(args[2], ast.start, 'Function formatScientific requires a string locale');
          return runLocalFunction(ast.start, () => formatScientific(value, digits, locale));
        }
        case 'formatCurrency': {
          const value = args[0] === null
            ? null
            : requireNumber(args[0], ast.start, 'Function formatCurrency requires a number or null');
          const currency = args[1] === undefined
            ? 'USD'
            : requireString(args[1], ast.start, 'Function formatCurrency requires a string currency code');
          const digits = args[2] === undefined
            ? 2
            : requireNumber(args[2], ast.start, 'Function formatCurrency requires numeric fraction digits');
          const locale = args[3] === undefined
            ? 'en-US'
            : requireString(args[3], ast.start, 'Function formatCurrency requires a string locale');
          return runLocalFunction(ast.start, () => formatCurrency(value, currency, digits, locale));
        }
        case 'trim':
          return runLocalFunction(ast.start, () =>
            trimText(requireString(args[0], ast.start, 'Function trim requires a string')));
        case 'lower':
          return runLocalFunction(ast.start, () =>
            lowerText(requireString(args[0], ast.start, 'Function lower requires a string')));
        case 'upper':
          return runLocalFunction(ast.start, () =>
            upperText(requireString(args[0], ast.start, 'Function upper requires a string')));
        case 'startsWith':
          return runLocalFunction(ast.start, () =>
            startsWithText(
              requireString(args[0], ast.start, 'Function startsWith requires a string'),
              requireString(args[1], ast.start, 'Function startsWith requires a string search value'),
            ));
        case 'endsWith':
          return runLocalFunction(ast.start, () =>
            endsWithText(
              requireString(args[0], ast.start, 'Function endsWith requires a string'),
              requireString(args[1], ast.start, 'Function endsWith requires a string search value'),
            ));
        case 'replace': {
          const text = requireString(args[0], ast.start, 'Function replace requires a string');
          const search = requireString(args[1], ast.start, 'Function replace requires a string search value');
          const replacement = requireString(args[2], ast.start, 'Function replace requires a string replacement');
          return runLocalFunction(ast.start, () => replaceLiteral(text, search, replacement));
        }
        case 'slice': {
          const text = requireString(args[0], ast.start, 'Function slice requires a string');
          const start = requireNumber(args[1], ast.start, 'Function slice requires a numeric start index');
          const end = args[2] === undefined
            ? undefined
            : requireNumber(args[2], ast.start, 'Function slice requires a numeric end index');
          return runLocalFunction(ast.start, () => sliceCodePoints(text, start, end));
        }
        case 'ifBlank': {
          const text = requireString(args[0], ast.start, 'Function ifBlank requires a string');
          const fallback = requireString(args[1], ast.start, 'Function ifBlank requires a string fallback');
          return runLocalFunction(ast.start, () => {
            const trimmed = trimText(text);
            return trimmed === '' ? fallback : trimmed;
          });
        }
        case 'dateCompare': {
          const left = requireString(args[0], ast.start, 'Function dateCompare requires a date string');
          const right = requireString(args[1], ast.start, 'Function dateCompare requires a date string');
          return runLocalFunction(ast.start, () => compareDates(left, right));
        }
        case 'dateDiff': {
          const left = requireString(args[0], ast.start, 'Function dateDiff requires a date string');
          const right = requireString(args[1], ast.start, 'Function dateDiff requires a date string');
          const unit = args[2] === undefined
            ? 'days'
            : requireString(args[2], ast.start, 'Function dateDiff requires a string unit');
          return runLocalFunction(ast.start, () => diffDates(left, right, unit));
        }
        case 'dateAdd': {
          const date = requireString(args[0], ast.start, 'Function dateAdd requires a date string');
          const amount = requireNumber(args[1], ast.start, 'Function dateAdd requires a numeric amount');
          const unit = args[2] === undefined
            ? 'days'
            : requireString(args[2], ast.start, 'Function dateAdd requires a string unit');
          return runLocalFunction(ast.start, () => addDates(date, amount, unit));
        }
        case 'formatDate': {
          const date = requireString(args[0], ast.start, 'Function formatDate requires a date string');
          const locale = args[1] === undefined
            ? 'en-US'
            : requireString(args[1], ast.start, 'Function formatDate requires a string locale');
          return runLocalFunction(ast.start, () => formatCalendarDate(date, locale));
        }
      }
      break;
    }
  }
  throw new LocalExpressionError('expression-eval', 'Unsupported expression.', 0);
}

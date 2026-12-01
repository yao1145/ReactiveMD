import { LocalFunctionError, ensureStringBudget, requireLocale } from './formatting';
import { MAX_LOCAL_ARRAY_LENGTH, MAX_LOCAL_STRING_LENGTH } from '../../../contracts/limits';

/**
 * Deterministic string and calendar-date functions for the local expression
 * language. Strings use locale-independent Unicode case mapping. Dates are
 * strict `YYYY-MM-DD` calendar days interpreted at UTC midnight, so results do
 * not depend on the host time zone or daylight-saving transitions.
 */

function domain(message: string): never {
  throw new LocalFunctionError('expression-domain', message);
}

/* ------------------------------------------------------------------ */
/* Strings                                                             */
/* ------------------------------------------------------------------ */

export function trimText(text: string): string {
  return ensureStringBudget(text.trim(), 'trim result');
}

/** Unicode default lower-case mapping; not tailored to a locale. */
export function lowerText(text: string): string {
  return ensureStringBudget(text.toLowerCase(), 'lower result');
}

/** Unicode default upper-case mapping; not tailored to a locale. */
export function upperText(text: string): string {
  return ensureStringBudget(text.toUpperCase(), 'upper result');
}

export function startsWithText(text: string, search: string): boolean {
  return text.startsWith(search);
}

export function endsWithText(text: string, search: string): boolean {
  return text.endsWith(search);
}

/**
 * Replace every non-overlapping literal occurrence. There is no pattern or
 * replacement-template interpretation, so `$&` and friends stay literal.
 * The exact output size is counted before building any result.
 */
export function replaceLiteral(text: string, search: string, replacement: string): string {
  if (search.length === 0) domain('replace search text must not be empty.');

  const growth = replacement.length - search.length;
  if (growth > 0) {
    let matches = 0;
    let scan = 0;
    for (;;) {
      const index = text.indexOf(search, scan);
      if (index < 0) break;
      matches += 1;
      scan = index + search.length;
    }
    if (text.length + matches * growth > MAX_LOCAL_STRING_LENGTH) {
      throw new LocalFunctionError(
        'expression-budget',
        `replace result would exceed the ${MAX_LOCAL_STRING_LENGTH}-character limit.`,
      );
    }
  }

  let result = '';
  let cursor = 0;
  for (;;) {
    const index = text.indexOf(search, cursor);
    if (index < 0) break;
    result += text.slice(cursor, index);
    result += replacement;
    cursor = index + search.length;
  }
  result += text.slice(cursor);
  return ensureStringBudget(result, 'replace result');
}

function normalizeSliceIndex(index: number, length: number): number {
  if (index < 0) return Math.max(length + index, 0);
  return Math.min(index, length);
}

/**
 * Slice by Unicode code point, matching `len()` rather than UTF-16 units.
 * Negative indexes count from the end and out-of-range indexes are clamped.
 */
export function sliceCodePoints(text: string, start: number, end: number | undefined): string {
  if (!Number.isInteger(start)) domain('slice start must be an integer.');
  if (end !== undefined && !Number.isInteger(end)) domain('slice end must be an integer.');

  const codePoints = Array.from(text);
  const length = codePoints.length;
  const from = normalizeSliceIndex(start, length);
  const to = end === undefined ? length : normalizeSliceIndex(end, length);
  if (to <= from) return '';
  return ensureStringBudget(codePoints.slice(from, to).join(''), 'slice result');
}

const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Strict base-10 conversion for `number(text)`. Surrounding whitespace is
 * ignored; thousands separators, hexadecimal, Infinity and NaN are rejected.
 */
export function parseNumberText(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') domain('number requires a non-empty numeric string.');
  if (!NUMERIC_TEXT.test(trimmed)) domain(`number cannot parse "${text}" as a decimal number.`);
  const value = Number(trimmed);
  if (!Number.isFinite(value)) domain('number result must be a finite number.');
  return value;
}

/**
 * Join one homogeneous string or numeric array with a literal separator.
 * Numeric members use JavaScript number text, never locale formatting.
 */
export function joinValues(values: readonly (string | number)[], separator: string): string {
  let numeric: boolean | null = null;
  const parts: string[] = [];
  let total = separator.length * Math.max(0, values.length - 1);
  for (const value of values) {
    const isString = typeof value === 'string';
    if (!isString && !(typeof value === 'number' && Number.isFinite(value))) {
      throw new LocalFunctionError('expression-type', 'join requires a string or numeric array.');
    }
    if (numeric === null) numeric = !isString;
    else if (numeric !== !isString) {
      throw new LocalFunctionError('expression-type', 'join requires an array with one member type.');
    }
    const text = isString ? value : String(value);
    parts.push(text);
    total += text.length;
    if (total > MAX_LOCAL_STRING_LENGTH) {
      throw new LocalFunctionError(
        'expression-budget',
        `join result would exceed the ${MAX_LOCAL_STRING_LENGTH}-character limit.`,
      );
    }
  }
  return ensureStringBudget(parts.join(separator), 'join result');
}

/**
 * Split by a literal separator. An empty separator splits into Unicode code
 * points, matching `len()` and `slice()`. Array and member budgets are checked
 * before the full result is constructed.
 */
export function splitText(text: string, separator: string): string[] {
  if (separator === '') {
    const codePoints = Array.from(text);
    if (codePoints.length > MAX_LOCAL_ARRAY_LENGTH) {
      throw new LocalFunctionError(
        'expression-budget',
        `split result would exceed the ${MAX_LOCAL_ARRAY_LENGTH}-item limit.`,
      );
    }
    return codePoints;
  }
  let count = 1;
  let cursor = 0;
  for (;;) {
    const index = text.indexOf(separator, cursor);
    if (index < 0) break;
    count += 1;
    cursor = index + separator.length;
  }
  if (count > MAX_LOCAL_ARRAY_LENGTH) {
    throw new LocalFunctionError(
      'expression-budget',
      `split result would exceed the ${MAX_LOCAL_ARRAY_LENGTH}-item limit.`,
    );
  }
  return text.split(separator);
}

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const MILLISECONDS_PER_DAY = 86_400_000;

const DIFF_UNITS: ReadonlyMap<string, number> = new Map([
  ['days', MILLISECONDS_PER_DAY],
  ['hours', 3_600_000],
  ['minutes', 60_000],
  ['seconds', 1_000],
  ['milliseconds', 1],
]);
const DIFF_UNIT_NAMES = 'days, hours, minutes, seconds or milliseconds';

/**
 * Parse a strict `YYYY-MM-DD` calendar date as UTC midnight. Years are accepted
 * in the range 0001-9999. `setUTCFullYear` is used so years 0001-0099 are not
 * mapped onto 1900-1999 by `Date.UTC`; calendar overflow (such as 29 February
 * in a common year) is rejected instead of rolling into the next month.
 */
function parseUtcDate(text: string): number {
  const timestamp = localDateTimestamp(text);
  if (timestamp === null) {
    throw new LocalFunctionError(
      'expression-domain',
      `Date "${text}" must be a valid YYYY-MM-DD calendar date in years 0001-9999.`,
    );
  }
  return timestamp;
}

/** Compare two calendar dates: -1 when `left` is earlier, 0 when equal, 1 later. */
export function compareDates(left: string, right: string): number {
  const a = parseUtcDate(left);
  const b = parseUtcDate(right);
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Signed `left - right` difference in the requested unit. */
export function diffDates(left: string, right: string, unit = 'days'): number {
  const divisor = DIFF_UNITS.get(unit);
  if (divisor === undefined) domain(`dateDiff unit must be ${DIFF_UNIT_NAMES}.`);
  const a = parseUtcDate(left);
  const b = parseUtcDate(right);
  return (a - b) / divisor;
}

/**
 * Add a signed amount in the requested unit and return the resulting UTC
 * calendar date. The result must stay within years 0001-9999.
 */
export function addDates(date: string, amount: number, unit = 'days'): string {
  const divisor = DIFF_UNITS.get(unit);
  if (divisor === undefined) domain(`dateAdd unit must be ${DIFF_UNIT_NAMES}.`);
  if (!Number.isFinite(amount)) domain('dateAdd amount must be a finite number.');
  // Find the containing UTC day before adding the offset to the epoch time.
  // Check the quotient against the original amount in case it rounded up to
  // an integer, including a tiny negative amount that rounded to negative zero.
  const unitsPerDay = MILLISECONDS_PER_DAY / divisor;
  let days = Math.floor(amount / unitsPerDay);
  if (amount < days * unitsPerDay) days -= 1;
  const result = new Date(parseUtcDate(date) + days * MILLISECONDS_PER_DAY);
  if (!Number.isFinite(result.getTime())) domain('dateAdd result must be a valid calendar date.');
  let text: string;
  try {
    text = result.toISOString().slice(0, 10);
  } catch {
    domain('dateAdd result must be a valid calendar date.');
  }
  if (localDateTimestamp(text) === null) domain('dateAdd result must stay within years 0001-9999.');
  return text;
}

/** Localized medium date text in UTC, using the explicit supported locales. */
export function formatCalendarDate(date: string, locale = 'en-US'): string {
  const validLocale = requireLocale(locale);
  const timestamp = parseUtcDate(date);
  let formatter: Intl.DateTimeFormat | undefined;
  try {
    formatter = new Intl.DateTimeFormat(validLocale, {
      dateStyle: 'medium',
      timeZone: 'UTC',
      calendar: 'gregory',
    });
  } catch {
    formatter = undefined;
  }
  if (formatter === undefined) domain(`Cannot format a date for locale "${validLocale}".`);
  return ensureStringBudget(formatter.format(new Date(timestamp)), 'Formatted date');
}

/** Shared Gregorian date-only calendar, compatible with native date inputs. */
function localDateTimestamp(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Date.UTC maps years 0..99 to 1900..1999. Set the full year explicitly.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.getTime()
    : null;
}

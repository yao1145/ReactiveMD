import type { DatasetFunctionName } from './expression/values';

const ORDERED_DATASET = 'ordered-dataset';
const HEADER_START = 3;

/** Flat string constants survive the same transport as other expression values. */
export function datasetValues(header: readonly string[], keyIndex: number): string[] {
  return [ORDERED_DATASET, String(header.length), String(keyIndex), ...header];
}

type Selector = string | number;

function resolvePosition(
  values: readonly string[], selector: Selector, count: number, start: number, stride: number,
  chargeWork: (units: number) => void,
): number {
  if (typeof selector === 'number') {
    return Number.isSafeInteger(selector) && selector >= 0 && selector < count ? selector : -1;
  }
  chargeWork(count + selector.length);
  for (let index = 0; index < count; index += 1) {
    if (values[start + index * stride] === selector) return index;
  }
  return -1;
}

export function selectDataset(
  encoded: readonly unknown[], call: DatasetFunctionName, first: Selector, second: Selector | undefined,
  chargeWork: (units: number) => void,
): string | string[] | null {
  if (encoded[0] !== ORDERED_DATASET) {
    if (second === undefined) return [];
    if (typeof first !== 'string' || typeof second !== 'string') return null;
    chargeWork(first.length + second.length);
    return findLegacyCell(encoded, JSON.stringify([first, second]));
  }

  const values = encoded as readonly string[];
  const width = Number(values[1]);
  const keyIndex = Number(values[2]);
  const dataStart = HEADER_START + width;
  const rowCount = (values.length - dataStart) / width;
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(rowCount) || rowCount < 0) {
    return second === undefined ? [] : null;
  }

  if (second !== undefined) {
    const row = resolvePosition(values, first, rowCount, dataStart + keyIndex, width, chargeWork);
    if (row < 0) return null;
    const column = resolvePosition(values, second, width, HEADER_START, 1, chargeWork);
    return column < 0 ? null : values[dataStart + row * width + column];
  }
  if (call === 'row' || (call === 'lookup' && typeof first === 'number')) {
    const row = resolvePosition(values, first, rowCount, dataStart + keyIndex, width, chargeWork);
    if (row < 0) return [];
    chargeWork(width);
    const start = dataStart + row * width;
    return values.slice(start, start + width);
  }
  const column = resolvePosition(values, first, width, HEADER_START, 1, chargeWork);
  if (column < 0) return [];
  chargeWork(rowCount);
  const result: string[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    result.push(values[dataStart + row * width + column]);
  }
  return result;
}

/** Earlier compiled documents contain sorted cell key/value pairs. */
function findLegacyCell(values: readonly unknown[], key: string): string | null {
  let low = 0;
  let high = Math.floor(values.length / 2) - 1;
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const candidate = values[middle * 2];
    if (typeof candidate !== 'string') return null;
    if (candidate === key) {
      const value = values[middle * 2 + 1];
      return typeof value === 'string' ? value : null;
    }
    if (candidate < key) low = middle + 1;
    else high = middle - 1;
  }
  return null;
}

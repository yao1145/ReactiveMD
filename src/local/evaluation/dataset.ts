/** A collision-free key for an indexed cell, including Unicode and punctuation. */
export function datasetCellKey(row: string, column: string): string {
  return JSON.stringify([row, column]);
}

/** Dataset constants store sorted key/value pairs for bounded binary search. */
export function findDatasetCell(values: readonly unknown[], key: string): string | null {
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

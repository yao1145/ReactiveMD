import { formatAxisNumber } from './visual-helpers';

/** UTF-16 prefix that never ends with half of a surrogate pair. */
export function codeUnitPrefix(text: string, end: number): string {
  const prefix = text.slice(0, end);
  const last = prefix.charCodeAt(prefix.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? prefix.slice(0, -1) : prefix;
}

export function AxisTitleLabel({ text, max }: { text: string; max: number }) {
  const characters = Array.from(text);
  const shown = characters.length > max
    ? `${characters.slice(0, Math.max(1, max - 1)).join('')}…` : text;
  return <tspan aria-label={text} data-rmd-overflow-text={shown !== text ? text : undefined}>{shown}</tspan>;
}

export function chartDomain(values: number[], includeZero: boolean): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (includeZero) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  if (min === max) {
    const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.15 : 1;
    min -= pad;
    max += pad;
  } else {
    const pad = (max - min) * 0.06;
    min -= pad;
    max += pad;
    if (includeZero) {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }
  }
  return { min, max };
}

export function axisLeft(ticks: number[], hasTitle: boolean): number {
  return Math.max(46, ...ticks.map((tick) => formatAxisNumber(tick).length * 6 + (hasTitle ? 24 : 10)));
}

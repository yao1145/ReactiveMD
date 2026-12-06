/** Find the smallest contiguous replacement between two UTF-16 strings. */
export function sourceChange(before: string, after: string) {
  let from = 0, oldTo = before.length, newTo = after.length;
  // Compare the long unchanged prefix and suffix with native string
  // comparisons. Only the chunks containing edit boundaries need a JS scan.
  const chunk = 1024, limit = Math.min(oldTo, newTo);
  while (from + chunk <= limit && before.slice(from, from + chunk) === after.slice(from, from + chunk)) from += chunk;
  while (from < limit && before.charCodeAt(from) === after.charCodeAt(from)) from++;
  while (oldTo - chunk >= from && newTo - chunk >= from
    && before.slice(oldTo - chunk, oldTo) === after.slice(newTo - chunk, newTo)) {
    oldTo -= chunk;
    newTo -= chunk;
  }
  while (oldTo > from && newTo > from && before.charCodeAt(oldTo - 1) === after.charCodeAt(newTo - 1)) {
    oldTo--;
    newTo--;
  }
  return { from, oldTo, newTo, delta: newTo - oldTo };
}

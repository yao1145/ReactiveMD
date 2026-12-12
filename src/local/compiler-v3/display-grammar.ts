/** Prove display compatibility for a closed grammar, not computation validity.
 * No user macros, arbitrary command names, optional arguments, comments or
 * control symbols. Unsupported productions always use the original inspector.
 * Even with grouping, these limits are below the display scanner's token,
 * depth and expansion budgets. Plot semantics still use the plot compiler. */
const atom = /[A-Za-z0-9.,=+*/()-]|\\(?:sin|cos|tan|log|ln|exp|pi|alpha|beta|gamma|delta|theta|lambda|mu|sigma|omega|cdot|times|pm|le|ge)(?![a-zA-Z])/y;
const argument = /\\(frac|sqrt|mathrm|mathbf|mathit)(?=\{)/y;
const script = /[a-zA-Z0-9]/y;

// Only neutral, flat sums of molecular formulas. No isotopes, bonds,
// charges, escaped text, units or state annotation. Bound mhchem expansion.
function neutralEquation(text: string): boolean {
  if (text.length > 68 || !text.endsWith('}')) return false;
  const sides = text.slice(4, -1).split(' -> ');
  if (sides.length > 2) return false;
  let count = 0;
  for (const side of sides) {
    for (const term of side.split(' + ')) {
      if (++count > 6 || !/^(?:[1-9]\d? )?(?:[A-Z][a-z]?(?:[1-9]\d?)?){1,6}$/.test(term)) return false;
    }
  }
  return true;
}

function expression(text: string): boolean {
  let at = 0;
  function consume(token: RegExp) {
    token.lastIndex = at;
    if (!token.test(text)) return false;
    at = token.lastIndex;
    return true;
  }
  function group(depth: number): boolean {
    if (text[at++] !== '{' || depth >= 8 || !sequence(depth + 1)) return false;
    return text[at++] === '}';
  }
  function sequence(depth: number): boolean {
    let any = false;
    while (at < text.length) {
      if (text[at] === ' ') { at++; continue; }
      if (text[at] === '}') break;
      if (!consume(atom)) {
        argument.lastIndex = at;
        const match = argument.exec(text);
        if (!match) return false;
        at = argument.lastIndex;
        if (!group(depth) || (match[1] === 'frac' && !group(depth))) return false;
      }
      // Each atom accepts at most one script of each kind.
      const first = text[at];
      if (first === '^' || first === '_') {
        at++;
        if (!consume(script) && !group(depth)) return false;
        if (text[at] === (first === '^' ? '_' : '^')) {
          at++;
          if (!consume(script) && !group(depth)) return false;
        }
      }
      any = true;
    }
    return any;
  }
  return sequence(0) && at === text.length;
}

export function certifiedDisplay(source: string): boolean {
  if (source.length > 256 || /[^ -~]/.test(source)) return false;
  if (/^[ a-zA-Z0-9.,=+*/()-]+$/.test(source)) return true;
  const text = source.trim();
  if (text.startsWith('\\ce{')) return neutralEquation(text);
  if (!text.startsWith('\\begin{')) return expression(text);
  const match = /^\\begin\{(aligned|cases)\}(.+)\\end\{\1\}$/.exec(text);
  if (!match) return false;
  const rows = match[2].split('\\\\');
  if (rows.length > 8) return false;
  for (const row of rows) {
    const cells = row.split('&');
    if (cells.length > 2 || !cells.every(expression)) return false;
  }
  return true;
}

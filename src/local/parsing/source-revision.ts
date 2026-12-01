import { LOCAL_SYNTAX_VERSION } from '../types';

export const SOURCE_REVISION = /^<!--[ \t]*reactive-md:[ \t]*(local-draft-[1-9][0-9]*)(?:[ \t]+\+[ \t]+([a-z][a-z0-9-]*))?[ \t]*-->$/;

/** Only the source prologue can change which tags the structural scanner knows. */
export function hasMacroSourceDirective(source: string): boolean {
  if (!source.includes('+')) return false;
  const whitespace = /[ \t\r\n]*/y;
  let cursor = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (cursor < source.length) {
    whitespace.lastIndex = cursor;
    cursor += whitespace.exec(source)![0].length;
    if (!source.startsWith('<!--', cursor)) return false;
    const close = source.indexOf('-->', cursor + 4);
    if (close < 0) return false;
    const end = close + 3;
    const directive = SOURCE_REVISION.exec(source.slice(cursor, end));
    if (directive) {
      const startOfLine = source.lastIndexOf('\n', cursor - 1) + 1;
      const prefix = source.slice(startOfLine, cursor).replace(/^\uFEFF/, '');
      const nextLine = source.indexOf('\n', end);
      const suffix = source.slice(end, nextLine < 0 ? source.length : nextLine);
      return directive[1] === LOCAL_SYNTAX_VERSION && directive[2] === 'macros'
        && /^ {0,3}$/.test(prefix) && /^[ \t\r]*$/.test(suffix);
    }
    cursor = end;
  }
  return false;
}

import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { Diagnostic, SourceRange } from '../../../local/types';
import { SourceContext } from '../../../local/source/source-context';

export type RegisterRenderIssue = (diagnostic: Diagnostic) => () => void;

interface RenderIssueScope {
  readonly source: string;
  readonly range: SourceRange;
  readonly block: boolean;
  readonly register: RegisterRenderIssue;
}

export const LocalRenderIssueScope = createContext<RenderIssueScope | null>(null);
const sourceContexts = new WeakMap<RegisterRenderIssue, SourceContext>();

export function LocalRenderIssue({ message, diagnostics, children }: {
  message: string;
  diagnostics?: readonly Diagnostic[];
  children?: ReactNode;
}) {
  const scope = useContext(LocalRenderIssueScope);
  const register = scope?.register;
  const start = scope?.range.start;
  const end = scope?.range.end;
  const source = scope?.source;
  const signature = diagnostics?.map(item => `${item.code}:${item.range.start}:${item.range.end}:${item.message}`).join('\n');
  useEffect(() => {
    if (!register || start === undefined || end === undefined || source === undefined) return;
    if (diagnostics) {
      const unregister = diagnostics.map(register);
      return () => { for (const remove of unregister) remove(); };
    }
    let context = sourceContexts.get(register);
    if (!context || context.source !== source) {
      context = new SourceContext(source);
      sourceContexts.set(register, context);
    }
    const line = context.lineIndexAt(start);
    return register({
      code: 'local.runtime.render', message, severity: 'error', phase: 'runtime',
      recoverable: true, range: { start, end }, line: line + 1, column: start - context.lineStarts[line] + 1,
    });
  }, [register, source, start, end, message, signature]);

  if (!scope) return children;
  return (
    <span className={scope.block ? 'local-fallback local-fallback-block' : 'local-fallback local-fallback-inline'}
      data-local-fallback="">
      {scope.source.slice(scope.range.start, scope.range.end)}
    </span>
  );
}

import type { LocalComponentContext } from '../../react/component-api';
import { rawAttr, type useAuthorComponentRoot } from '../../react/component-utils';

/** True when the component reads its options from an `options` expression. */
export function dynamicOptions(context: LocalComponentContext): boolean {
  return rawAttr(context.content, 'options') !== undefined;
}


export function EmptyOptions({
  authorRoot,
  className,
  component,
  label,
  message,
}: {
  authorRoot: ReturnType<ReturnType<typeof useAuthorComponentRoot>>;
  className: string;
  component: string;
  label: string;
  message: string;
}) {
  return (
    <div
      {...authorRoot}
      className={`md-control ${className} local-empty-options`}
      data-rmd-component={component}
      data-rmd-empty-options=""
      aria-disabled="true"
    >
      <span className="md-label">{label}</span>
      <span className="md-hint">{message}</span>
    </div>
  );
}

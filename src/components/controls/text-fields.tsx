import { useId, type ChangeEvent, type CompositionEvent } from 'react';
import type { LocalComponentContext } from '../../react/component-api';
import {
  currentValue, displayValue, FieldError, numberAttr, PrintValue, rawAttr, readBooleanAttr, staticText, StaticValue, textAttr,
  useAuthorComponentRoot, useComponentView, useDisabled, useSourceAttributes, useValidationField, useWriter,
} from '../../react/component-utils';
import { textProblem } from '../../react/field-validation';
import { useDraftField, useSubmissionField } from '../../react/use-draft-field';

function lengthProp(context: LocalComponentContext, name: string): number | undefined {
  if (context.content.attrs[name] === undefined) return undefined;
  return Math.max(0, Math.floor(numberAttr(context, name, 0)));
}

export function InputView(context: LocalComponentContext) {
  const view = useComponentView(context);
  const label = textAttr(context, 'label', view.content.name || view.t('Input', '输入'));
  const email = (rawAttr(view.content, 'type') ?? 'text') === 'email';
  return <TextFieldView context={context} label={label} email={email} />;
}

export function TextareaView(context: LocalComponentContext) {
  const view = useComponentView(context);
  const label = textAttr(context, 'label', view.t('Text', '文本'));
  const rows = Math.min(40, Math.max(1, Math.floor(numberAttr(context, 'rows', 4))));
  return <TextFieldView context={context} label={label} multiline rows={rows} />;
}

/**
 * Shared single-line and multiline text field. The public views only choose
 * the label fallback, email type and textarea rows; draft state, validation
 * and event timing are identical, so they live here once.
 */
function TextFieldView({
  context,
  label,
  email = false,
  multiline = false,
  rows,
}: {
  context: LocalComponentContext;
  label: string;
  email?: boolean;
  multiline?: boolean;
  rows?: number;
}) {
  const authorRoot = useAuthorComponentRoot(context);
  const view = useComponentView(context);
  const domId = useId();
  const sourceAttrs = useSourceAttributes(context);
  const { content, mode, t } = view;
  const { write, error, setError } = useWriter(context);
  const placeholder = textAttr(context, 'placeholder', '');
  const requiredRead = readBooleanAttr(context, 'required', false);
  const required = requiredRead.ok ? requiredRead.value : false;
  const requiredDynamic = (rawAttr(content, 'required') ?? '').includes('{{');
  const { disabled, invalid: disabledInvalid } = useDisabled(context);
  const validation = useValidationField(context);
  const minLength = lengthProp(context, 'min-length');
  const maxLength = lengthProp(context, 'max-length');
  const display = displayValue(currentValue(context));
  const className = multiline ? 'local-textarea' : `local-input${email ? ' local-input-email' : ''}`;

  const {
    draft, setDraft,
    setFocused,
    touched, setTouched,
    draftError, setDraftError,
    composing, pendingDraft,
  } = useDraftField(context, display, setError);

  const problemFor = (value: string) =>
    textProblem(value, { required, minLength, maxLength, email }, t);
  useSubmissionField(context, (value) => {
    if (composing.current) return 'invalid';
    const current = displayValue(value);
    const candidate = pendingDraft.current ?? current;
    if (required && candidate === '') return 'required';
    if (candidate !== current) return 'invalid';
  });

  if (mode === 'static') {
    return (
      <StaticValue authorRoot={authorRoot()}
        className={className}
        label={label}
        value={staticText(display)}
        multiline={multiline}
      />
    );
  }

  const commitDraft = (value: string): void => {
    if (write(value)) pendingDraft.current = undefined;
  };

  const fieldProps = {
    id: `${domId}-${multiline ? 'textarea' : 'input'}`,
    className: 'md-text-input',
    value: draft,
    placeholder: placeholder || undefined,
    disabled,
    'aria-required': required || undefined,
    'aria-invalid': draftError || error || validation.invalid || !requiredRead.ok ? true : undefined,
    'aria-describedby': validation.describedBy,
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      setTouched(true);
      const problem = problemFor(draft);
      setDraftError(problem);
      if (!problem && draft !== display) commitDraft(draft);
    },
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      setDraft(value);
      setError(null);
      if (touched) setDraftError(problemFor(value));
      if (!composing.current && problemFor(value) === null) commitDraft(value);
    },
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      composing.current = false;
      const value = event.currentTarget.value;
      setDraft(value);
      if (touched) setDraftError(problemFor(value));
      if (problemFor(value) === null) commitDraft(value);
    },
  };

  return (
    <div {...authorRoot()}
      className={`md-control ${className}`}
      data-rmd-component={multiline ? 'textarea' : 'input'}
      {...sourceAttrs}
    >
      <label className="md-label" htmlFor={fieldProps.id}>
        {label}
      </label>
      {multiline
        ? <textarea {...fieldProps} rows={rows} />
        : <input {...fieldProps} type={email ? 'email' : 'text'} />}
      <PrintValue value={staticText(display)} block={multiline} />
      <FieldError message={disabledInvalid || !requiredRead.ok ? t('Cannot compute', '无法计算') : (draftError ?? error ?? (requiredDynamic && required && display === '' ? t('This field is required', '请填写此字段') : null))} />
    </div>
  );
}

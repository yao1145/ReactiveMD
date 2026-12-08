import { useId, type ChangeEvent } from 'react';
import type { LocalComponentContext } from '../../react/component-api';
import {
  currentValue, FieldError, numberAttr, numberConstraint, PrintValue, staticText, StaticValue, textAttr,
  useAuthorComponentRoot, useDisabled, useSourceAttributes, useValidationField, useWriter,
} from '../../react/component-utils';
import { useDraftField, useSubmissionField } from '../../react/use-draft-field';

type NumberDraft =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'valid'; value: number };

function parseNumberDraft(text: string): NumberDraft {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '+' || trimmed === '.' || trimmed === '-.') {
    return { kind: 'empty' };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { kind: 'invalid' };
  return { kind: 'valid', value };
}

function numberProblem(
  value: number,
  min: number | undefined,
  max: number | undefined,
  step: number,
  t: (en: string, zh: string) => string,
): string | null {
  const tolerance = 1e-9 * Math.max(1, Math.abs(value));
  if (min !== undefined && value < min - tolerance) {
    return t(`Must be at least ${min}`, `不能小于 ${min}`);
  }
  if (max !== undefined && value > max + tolerance) {
    return t(`Must be at most ${max}`, `不能大于 ${max}`);
  }
  if (!Number.isFinite(step) || step <= 0) {
    return t('Step must be greater than 0', '步长必须大于 0');
  }
  const base = min ?? 0;
  const quotient = (value - base) / step;
  const nearest = Math.round(quotient);
  if (Math.abs(quotient - nearest) > 1e-9 * Math.max(1, Math.abs(quotient))) {
    return t(`Must be a multiple of ${step}`, `需要按步长 ${step} 取值`);
  }
  return null;
}

export function NumberView(context: LocalComponentContext) {
  const authorRoot = useAuthorComponentRoot(context);
  const domId = useId();
  const sourceAttrs = useSourceAttributes(context);
  const { mode, locale: { t } } = context;
  const { write, error, setError } = useWriter(context);
  const label = textAttr(context, 'label', t('Number', '数字'));
  const { disabled, invalid: disabledInvalid } = useDisabled(context);
  const validation = useValidationField(context);
  const minRead = numberConstraint(context, 'min');
  const maxRead = numberConstraint(context, 'max');
  const min = minRead.present && !minRead.error ? minRead.value : undefined;
  const max = maxRead.present && !maxRead.error ? maxRead.value : undefined;
  const constraintError = minRead.error || maxRead.error;
  const step = numberAttr(context, 'step', 1);
  const stored = currentValue(context);
  const numericValue = typeof stored === 'number' && Number.isFinite(stored) ? stored : undefined;
  const display = numericValue === undefined ? '' : String(numericValue);

  const {
    draft, setDraft,
    focused, setFocused,
    touched, setTouched,
    draftError, setDraftError,
    composing, pendingDraft,
  } = useDraftField(context, display, setError);

  useSubmissionField(context, (value) => {
    if (composing.current) return 'invalid';
    const pending = pendingDraft.current;
    if (pending !== undefined) {
      const parsed = parseNumberDraft(pending);
      if (parsed.kind !== 'valid' || parsed.value !== value) return 'invalid';
    }
  });

  const hint = (
    <>
      {min !== undefined ? t(`Min ${min}`, `最小 ${min}`) : ''}
      {min !== undefined && max !== undefined ? ' · ' : ''}
      {max !== undefined ? t(`Max ${max}`, `最大 ${max}`) : ''}
      {step !== undefined ? t(` · Step ${step}`, ` · 步长 ${step}`) : ''}
    </>
  );

  if (mode === 'static') {
    return (
      <StaticValue authorRoot={authorRoot()}
        className="local-number"
        label={label}
        value={staticText(display)}
        hint={hint}
      />
    );
  }

  const storedProblem = numericValue === undefined ? null : numberProblem(numericValue, min, max, step, t);
  const commitText = (text: string, reportProblem: boolean): boolean => {
    const parsed = parseNumberDraft(text);
    if (parsed.kind !== 'valid') {
      if (reportProblem) setDraftError(t('Enter a valid number', '请输入有效数字'));
      return false;
    }
    const problem = numberProblem(parsed.value, min, max, step, t);
    if (problem) {
      if (reportProblem) setDraftError(problem);
      return false;
    }
    setDraftError(null);
    const accepted = write(parsed.value);
    if (accepted) pendingDraft.current = undefined;
    return accepted;
  };

  return (
    <div {...authorRoot()} className="md-control local-number" data-rmd-component="number" {...sourceAttrs}>
      <label className="md-label" htmlFor={`${domId}-number`}>
        {label}
      </label>
      <input
        id={`${domId}-number`}
        className="md-text-input"
        type="text"
        inputMode="decimal"
        value={draft}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-invalid={draftError || error || validation.invalid || constraintError || (!focused && storedProblem) ? true : undefined}
        aria-describedby={validation.describedBy}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setTouched(true);
          commitText(draft, true);
        }}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const text = event.target.value;
          setDraft(text);
          setError(null);
          if (!composing.current) commitText(text, touched);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          setDraft(event.currentTarget.value);
          commitText(event.currentTarget.value, touched);
        }}
      />
      <PrintValue value={staticText(display)} />
      {min !== undefined || max !== undefined || step !== undefined ? (
        <span className="md-hint">{hint}</span>
      ) : null}
      <FieldError message={disabledInvalid || constraintError ? t('Cannot compute', '无法计算') : (draftError ?? error ?? (!focused ? storedProblem : null))} />
    </div>
  );
}

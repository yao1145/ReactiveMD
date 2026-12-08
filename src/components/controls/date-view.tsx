import { useId, useState } from 'react';
import type { LocalComponentContext } from '../../react/component-api';
import { DatePicker as UiarcDatePicker } from '../uiarc/date-picker/date-picker';
import {
  useAuthorComponentRoot,
  StaticValue,
  PrintValue,
  FieldError,
  currentValue,
  dateConstraint,
  rawAttr,
  readBooleanAttr,
  staticText,
  textAttr,
  useComponentView,
  useDisabled,
  useResetToken,
  useSourceAttributes,
  useValidationField,
  useWriter,
} from '../../react/component-utils';

/** ISO date strings stay keyed to the reader's local calendar, never UTC. */
const DATE_VALUE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateValue(text: string): Date | undefined {
  const match = DATE_VALUE.exec(text);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || year > 9999) return undefined;
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  // Date normalizes impossible days, so reject values that moved.
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : undefined;
}

function dateValueKey(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function DateView(context: LocalComponentContext) {
  const authorRoot = useAuthorComponentRoot(context);
  const view = useComponentView(context);
  const domId = useId();
  const sourceAttrs = useSourceAttributes(context);
  const { content, mode, locale, t } = view;
  const { write, error } = useWriter(context);
  const label = textAttr(context, 'label', t('Date', '日期'));
  const { disabled, invalid: disabledInvalid } = useDisabled(context);
  const validation = useValidationField(context);
  const requiredRead = readBooleanAttr(context, 'required', false);
  const required = requiredRead.ok ? requiredRead.value : false;
  const requiredDynamic = (rawAttr(content, 'required') ?? '').includes('{{');
  const minRead = dateConstraint(context, 'min');
  const maxRead = dateConstraint(context, 'max');
  const min = minRead.present && !minRead.error ? minRead.value : '';
  const max = maxRead.present && !maxRead.error ? maxRead.value : '';
  const constraintError = minRead.error || maxRead.error || !requiredRead.ok;
  const stored = currentValue(context);
  const value = typeof stored === 'string' ? stored : '';
  const [touched, setTouched] = useState(false);
  useResetToken(context, () => setTouched(false));
  const rangeProblem = value !== '' && ((min !== '' && value < min) || (max !== '' && value > max))
    ? t(`Date must be between ${min || '…'} and ${max || '…'}`, `日期必须在 ${min || '…'} 与 ${max || '…'} 之间`)
    : null;
  const missingProblem = required && value === '' && (touched || requiredDynamic)
    ? t('Select a date', '请选择日期')
    : null;
  const problem = missingProblem ?? rangeProblem;

  if (mode === 'static') {
    return <StaticValue authorRoot={authorRoot()} className="local-date" label={label} value={staticText(value)} />;
  }

  const message = disabledInvalid || constraintError
    ? t('Cannot compute', '无法计算')
    : (problem ?? error);
  const errorId = message ? `${domId}-date-error` : undefined;
  return (
    <div {...authorRoot()}
      className="md-control local-date local-date-picker"
      data-rmd-part="control"
      {...sourceAttrs}
    >
      <UiarcDatePicker
        key={view.resetToken}
        id={`${domId}-date`}
        label={label}
        value={parseDateValue(value)}
        onChange={(date) => {
          setTouched(true);
          write(date ? dateValueKey(date) : '');
        }}
        onBlur={() => setTouched(true)}
        minDate={parseDateValue(min)}
        maxDate={parseDateValue(max)}
        locale={locale === 'zh' ? 'zh-CN' : 'en-US'}
        placeholder={t('Select a date', '请选择日期')}
        todayLabel={t('Today', '今天')}
        previousMonthLabel={t('Previous month', '上个月')}
        nextMonthLabel={t('Next month', '下个月')}
        clearLabel={t('Clear', '清除')}
        calendarLabel={t(`${label} calendar`, `${label} 日历`)}
        statusLabel={(formatted) => (formatted
          ? t(`Selected ${formatted}`, `已选择 ${formatted}`)
          : t('Choose a day', '请选择日期'))}
        showToday
        disabled={disabled}
        aria-required={required || undefined}
        invalid={Boolean(message) || validation.invalid}
        describedBy={[validation.describedBy, errorId].filter(Boolean).join(' ') || undefined}
      />
      <FieldError id={errorId} message={message} />
      <PrintValue value={staticText(value)} />
    </div>
  );
}

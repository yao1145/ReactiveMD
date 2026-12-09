import { useId } from 'react';
import type { LocalComponentContext } from '../../react/component-api';
import {
  accentStyle, currentValue, FieldError, LocalError, localColor, optionLabel, PrintValue, staticText, StaticValue, textAttr,
  useAuthorComponentRoot, useComponentView, useDisabled, useValidationField, useWriter,
} from '../../react/component-utils';
import { Select as UiarcSelect } from '../uiarc/select/select';
import { dynamicOptions, EmptyOptions } from './options';

export function SelectView(context: LocalComponentContext) {
  const authorRoot = useAuthorComponentRoot(context);
  const view = useComponentView(context);
  const domId = useId();
  const { content, mode, t } = view;
  const { write, error } = useWriter(context);
  const label = textAttr(context, 'label', t('Select', '选择'));
  const { disabled, invalid: disabledInvalid } = useDisabled(context);
  const validation = useValidationField(context);
  const options = context.children.options();
  const stored = currentValue(context);
  const current = typeof stored === 'string' ? stored : '';
  const active = options.some((option) => option.value === current)
    ? current
    : dynamicOptions(context) ? '' : options[0]?.value ?? '';
  const activeOption = options.find((option) => option.value === active);
  const activeLabel = activeOption ? optionLabel(context, activeOption) || active : '';

  if (options.length === 0) {
    if (dynamicOptions(context)) {
      return (
        <EmptyOptions authorRoot={authorRoot()}
          className="local-select"
          component="select"
          label={label}
          message={t('No options', '没有选项')}
        />
      );
    }
    return <LocalError message={t('Missing options', '缺少选项')} />;
  }

  if (mode === 'static') {
    return (
      <StaticValue authorRoot={authorRoot()}
        className="md-select local-select"
        label={label}
        value={staticText(activeLabel)}
      />
    );
  }

  // Map every option to an internal key: empty values and authored strings
  // that resemble a sentinel remain distinct without changing stored values.
  const uiOptions = options.map((option, index) => ({
    value: `${domId}-option-${index}`,
    label: optionLabel(context, option) || option.value,
  }));
  const uiValue = uiOptions[Math.max(0, options.findIndex(option => option.value === active))]?.value ?? '';
  const message = disabledInvalid ? t('Cannot compute', '无法计算') : error;
  const errorId = message ? `${domId}-select-error` : undefined;
  return (
    <div
      className="md-control md-select local-select"
      {...authorRoot(accentStyle(localColor(content)))}
      data-rmd-part="control"
    >
      <UiarcSelect
        deferMenu
        key={view.resetToken}
        id={`${domId}-select`}
        label={label}
        options={uiOptions}
        value={uiValue}
        placeholder={t('Select an option', '请选择选项')}
        onValueChange={(next) => {
          const index = uiOptions.findIndex((option) => option.value === next);
          const option = options[index];
          if (option) write(option.value);
        }}
        disabled={disabled}
        invalid={Boolean(message) || validation.invalid}
        describedBy={[validation.describedBy, errorId].filter(Boolean).join(' ') || undefined}
      />
      <FieldError id={errorId} message={message} />
      <PrintValue value={staticText(activeLabel)} />
    </div>
  );
}

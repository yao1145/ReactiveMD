import { defineReactComponent, defineReactPreset, type LocalReactComponent } from 'reactive-md/react';
import { useComponentState } from 'reactive-md/react/runtime';
import { definition } from './definition.js';
import { preset } from './preset.js';

export const discountStateVersion = 2;
type History = { previous: number | null; changes: number };
type Trace = (event: { kind: string; reason: string; version: number; fromVersion?: number }) => void;

function rate(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}
function validHistory(value: unknown): value is History {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { previous, changes } = value as Partial<History>;
  return (previous === null || rate(previous)) && typeof changes === 'number'
    && Number.isSafeInteger(changes) && changes >= 0;
}

// The binding owns the price calculation. Saved history never overwrites the
// document binding, even when a host restores an older comparison sidecar.
export function createDiscountSelector(onLifecycle?: Trace): LocalReactComponent {
  return defineReactComponent(definition, {
    render(context) {
      const history = useComponentState<History>(context, {
        version: discountStateVersion, autoSave: true, onLifecycle,
        initial: () => ({ previous: null, changes: 0 }),
        validate: validHistory,
        migrate: (old, version) => version === 1 && rate(old)
          ? { previous: old, changes: 1 } : undefined,
      });
      const binding = context.bindings.value;
      const current = binding.get();
      const { previous, changes } = history.value;
      const t = context.locale.t;
      const label = context.props.label ?? t('Discount', '折扣');
      const locked = context.disabled || !context.visible || context.bindings.isReadOnly || !rate(current);
      function select(next: number) {
        if (locked || !rate(current) || current === next || !rate(next)) return;
        const result = binding.set(next);
        if (!result.ok) return context.report(result.diagnostics);
        history.setValue({ previous: current, changes: Math.min(Number.MAX_SAFE_INTEGER, changes + 1) });
      }
      const choices = [10, 15, 20, 25];
      if (rate(current) && !choices.includes(current)) choices.push(current);
      return (
        <div role="group" aria-label={label} className="md-card" data-discount={context.props['state-key']}
          data-discount-changes={changes}>
          <div className="md-card-title">{label}: <output>{rate(current) ? current + '%' : '–'}</output></div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {choices.map(choice => (
              <button type="button" key={choice} aria-pressed={choice === current}
                className={choice === current ? 'md-button md-button-primary' : 'md-button'}
                disabled={locked} onClick={() => select(choice)}>{choice}%</button>
            ))}
            {previous !== null && (
              <button type="button" data-discount-previous disabled={locked || current === previous}
                onClick={() => select(previous)}>{t('Compare', '对比')} · {previous}%</button>
            )}
          </div>
          {history.error && <small role="status">{t('Comparison history unavailable', '无法保存对比记录')}</small>}
        </div>
      );
    },
    renderStatic(context) {
      const current = context.bindings.value.get();
      return <span data-discount-static>{context.props.label}: {rate(current) ? current + '%' : '–'}</span>;
    },
  });
}

export const discountSelectorReact = createDiscountSelector();
export const reactPreset = defineReactPreset({
  protocol: 'reactive-md-react-preset/v1',
  preset,
  components: [discountSelectorReact],
});
export default reactPreset;

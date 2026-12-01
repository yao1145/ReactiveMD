/**
 * Transform work shared by one compilation evaluation, runtime transaction or
 * document render. Expressions charge the stage they are evaluated with while
 * a transform call is active; ordinary evaluation never touches it.
 */
export interface TransformStage {
  /** Work units accumulated by every transform evaluated in this stage. */
  work: number;
}

export function createTransformStage(): TransformStage {
  return { work: 0 };
}

/**
 * Per-runtime stage budgets mirror the plot-budget cache: a new stage replaces
 * the old one when the document revision changes, so one revision keeps
 * accruing work while an edit starts fresh.
 */
interface TransformStageRecord {
  revision: number;
  stage: TransformStage;
}

const documentTransformStages = new WeakMap<object, TransformStageRecord>();

/** Opaque render-layer identities that share one runtime's stage. */
const runtimeStageKeys = new WeakMap<object, object>();

/**
 * Bind the identity components use for one runtime to the same stage key, so
 * tables, charts and `runtime.evaluate` draw on one render-wide budget.
 */
export function shareTransformStageKey(runtime: object, key: object): void {
  runtimeStageKeys.set(runtime, key);
}

/** Stage key for a runtime: its shared identity when registered, else itself. */
export function transformStageKeyOf(runtime: object): object {
  return runtimeStageKeys.get(runtime) ?? runtime;
}

export function transformStageFor(runtimeKey: object, revision: number): TransformStage {
  let record = documentTransformStages.get(runtimeKey);
  if (!record || record.revision !== revision) {
    record = { revision, stage: createTransformStage() };
    documentTransformStages.set(runtimeKey, record);
  }
  return record.stage;
}

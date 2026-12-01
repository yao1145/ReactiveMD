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

let activeStage: TransformStage | undefined;

export function currentTransformStage(): TransformStage | undefined {
  return activeStage;
}

/** Share a budget during synchronous work, including nested renderer calls. */
export function withTransformStage<T>(stage: TransformStage, run: () => T): T {
  const previous = activeStage;
  activeStage = stage;
  try {
    return run();
  } finally {
    activeStage = previous;
  }
}

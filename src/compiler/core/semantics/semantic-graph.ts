import type { ReportDiagnostic } from './compiler-structure';
import { sourceChange } from '../../../local/source/source-change';
import type { SourceRange } from '../../../local/types';

interface Task {
  readonly inputs: readonly unknown[];
  readonly reads: Set<string>;
  readonly value: unknown;
  seen: number;
}

export interface SemanticTaskStats {
  readonly evaluated: number;
  readonly reused: number;
}

/**
 * One graph per compile session. Tasks subscribe to individual facts as they
 * read them. Publishing a changed or removed fact invalidates its readers.
 * Tasks run in pipeline order so derived facts can invalidate later stages.
 */
export class SemanticGraph {
  private readonly tasks = new Map<string, Task>();
  private readonly readers = new Map<string, Set<string>>();
  private readonly facts = new Map<string, ReadonlyMap<string, unknown>>();
  private readonly outputs = new Map<string, Map<string, unknown>>();
  private readonly dirty = new Set<string>();
  private active: Set<string> | undefined;
  private revision = 0;
  private evaluated = 0;
  private reused = 0;
  private context: string | undefined;
  private source = '';
  private change: ReturnType<typeof sourceChange> | undefined;
  private locations = new Map<string, string>();
  private previousLocations = new Map<string, string>();
  private serial = 0;

  begin(source: string): void {
    this.revision++;
    this.evaluated = this.reused = 0;
    this.change = source === this.source ? undefined : sourceChange(this.source, source);
    this.source = source;
    this.previousLocations = this.locations;
    this.locations = new Map();
  }

  /** Anchor tasks with position-independent products across canonical ID shifts. */
  location(stage: string, range: SourceRange): string {
    const at = range.start;
    const position = stage + ':' + at;
    const change = this.change;
    const before = !change || at < change.from ? at
      : at >= change.newTo ? at + change.oldTo - change.newTo
      : undefined;
    const key = (before === undefined ? undefined : this.previousLocations.get(stage + ':' + before))
      ?? 'located:' + this.serial++;
    this.locations.set(position, key);
    return key;
  }

  configure(context: string): void {
    if (this.context === context) return;
    this.context = context;
    this.tasks.clear();
    this.readers.clear();
    this.dirty.clear();
    this.facts.clear();
    this.outputs.clear();
    this.previousLocations.clear();
  }

  end(): SemanticTaskStats {
    for (const [key, task] of this.tasks) {
      if (task.seen !== this.revision) this.remove(key, task);
    }
    return { evaluated: this.evaluated, reused: this.reused };
  }

  private remove(key: string, task: Task): void {
    this.tasks.delete(key);
    this.dirty.delete(key);
    for (const fact of task.reads) {
      const readers = this.readers.get(fact)!;
      readers.delete(key);
      if (!readers.size) this.readers.delete(fact);
    }
  }

  private invalidate(fact: string): void {
    for (const reader of this.readers.get(fact) ?? []) this.dirty.add(reader);
  }

  sync(scope: string, values: ReadonlyMap<string, unknown>): void {
    const previous = this.facts.get(scope);
    if (previous) {
      for (const [name, value] of previous) {
        if (!values.has(name) || !Object.is(values.get(name), value)) this.invalidate(scope + ':' + name);
      }
      for (const name of values.keys()) {
        if (!previous.has(name)) this.invalidate(scope + ':' + name);
      }
    }
    this.facts.set(scope, values);
  }

  /** Publish a derived fact before visiting its readers in dependency order. */
  write(scope: string, name: string, value: unknown): void {
    let values = this.outputs.get(scope);
    if (!values) this.outputs.set(scope, values = new Map());
    if (!Object.is(values.get(name), value)) this.invalidate(scope + ':' + name);
    values.set(name, value);
  }

  removeOutputs(scope: string, current: ReadonlySet<string>): void {
    const values = this.outputs.get(scope);
    if (!values) return;
    for (const name of values.keys()) {
      if (current.has(name)) continue;
      values.delete(name);
      this.invalidate(scope + ':' + name);
    }
  }

  read(scope: string, name: string): void {
    this.active?.add(scope + ':' + name);
  }

  /** Type lookups and tests for missing names register the same edge. */
  watch<T>(scope: string, values: Record<string, T>, shadow?: Record<string, T>): Record<string, T> {
    const target = shadow ? { ...values, ...shadow } : values;
    const read = (name: PropertyKey) => {
      if (typeof name === 'string' && (!shadow || !Object.hasOwn(shadow, name))) this.read(scope, name);
    };
    return new Proxy(target, {
      get(object, name, receiver) {
        read(name);
        return Reflect.get(object, name, receiver);
      },
      getOwnPropertyDescriptor(object, name) {
        read(name);
        return Reflect.getOwnPropertyDescriptor(object, name);
      },
    });
  }

  run<T>(key: string, inputs: readonly unknown[], report: ReportDiagnostic,
    evaluate: (report: ReportDiagnostic) => T, canReuse?: (cached: T) => boolean): T {
    const previous = this.tasks.get(key);
    if (previous && !this.dirty.has(key) && previous.inputs.length === inputs.length
      && inputs.every((input, index) => Object.is(input, previous.inputs[index]))
      && (!canReuse || canReuse(previous.value as T))) {
      previous.seen = this.revision;
      this.reused++;
      return previous.value as T;
    }
    if (previous) this.remove(key, previous);
    this.evaluated++;
    const reads = new Set<string>();
    const parent = this.active;
    this.active = reads;
    let reported = false;
    let value: T;
    try {
      value = evaluate((...args) => {
        reported = true;
        report(...args);
      });
    } finally {
      this.active = parent;
    }
    // Diagnostics depend on the current order, offsets and remaining budget.
    if (!reported) {
      this.tasks.set(key, { inputs, reads, value, seen: this.revision });
      for (const fact of reads) {
        let readers = this.readers.get(fact);
        if (!readers) this.readers.set(fact, readers = new Set());
        readers.add(key);
      }
    }
    return value;
  }
}

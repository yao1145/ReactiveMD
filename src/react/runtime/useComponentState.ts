import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalComponentContext } from '../component-api';
import type { LocalComponentStateHandle, LocalComponentStateSaveResult } from '../../runtime-services/component-state';

/** Opt-in, transient decisions. Never expose keys, source, sidecars or callbacks. */
export type LocalComponentStateEvent =
  | { kind: 'initialized'; reason: 'no-compatible-record' | 'duplicate-key' | 'incompatible-component'
      | 'unsupported-version' | 'invalid-shape' | 'migration-failed' | 'reset'; version: number }
  | { kind: 'restored'; reason: 'matching-record'; version: number }
  | { kind: 'migrated'; reason: 'older-schema'; version: number; fromVersion: number }
  | { kind: 'retained'; reason: 'same-owner'; version: number }
  | { kind: 'released'; reason: 'effect-cleanup'; version: number };

export interface UseComponentStateOptions<T> {
  /** Used when no valid saved state exists. Must be pure, including under StrictMode. */
  initial: () => T;
  /** Reject states that do not match the current shape. */
  validate?: (value: unknown) => value is T;
  /** Monotonic state version owned by the component. Defaults to 0. */
  version?: number;
  /** Pure upgrade of an older record. Return undefined to decline. No implicit write. */
  migrate?: (data: unknown, fromVersion: number) => T | undefined;
  /** Observe committed mounts, source moves, resets and effect cleanup (including StrictMode). */
  onLifecycle?: (event: LocalComponentStateEvent) => void;
  /** Save on every setValue. Defaults to false: saving stays explicit. */
  autoSave?: boolean;
}

export interface UseComponentStateResult<T> {
  value: T;
  setValue(next: T): void;
  /** Persist the current or supplied value. */
  save(next?: T): LocalComponentStateSaveResult;
  /** Delete the saved progress without changing the current in-memory value. */
  clear(): void;
  loaded: boolean;
  error: string | null;
}

type Initialization = Extract<LocalComponentStateEvent, { kind: 'initialized' }>['reason'];

function restore<T>(handle: LocalComponentStateHandle, options: UseComponentStateOptions<T>) {
  const version = options.version ?? 0;
  const start = (value: T, event: LocalComponentStateEvent, error: string | null = null) => ({
    value, error, loaded: event.kind !== 'initialized',
    lease: {
      key: handle.key, component: handle.component, componentVersion: handle.componentVersion,
      duplicate: handle.duplicate, version, event, active: true, reported: false,
    },
  });
  const fresh = (reason: Initialization, error: string | null = null) =>
    start(options.initial(), { kind: 'initialized', reason, version }, error);
  if (handle.duplicate) return fresh('duplicate-key');
  const record = handle.load();
  if (!record) return fresh('no-compatible-record');
  if (record.component !== handle.component || record.componentVersion !== handle.componentVersion) {
    return fresh('incompatible-component', 'Saved state belongs to a different component or version.');
  }
  let data: unknown = record.data;
  const fromVersion = record.stateVersion;
  if (fromVersion !== version) {
    const unsupported = 'Saved state version ' + fromVersion + ' is not supported (expected ' + version + ').';
    if (fromVersion > version || !options.migrate) return fresh('unsupported-version', unsupported);
    try {
      data = options.migrate(record.data, fromVersion);
    } catch {
      return fresh('migration-failed', 'The component could not migrate the saved state.');
    }
    if (data === undefined) return fresh('unsupported-version', unsupported);
  }
  try {
    if (options.validate && !options.validate(data)) return fresh('invalid-shape', 'Saved state does not match the current component shape.');
  } catch {
    return fresh('invalid-shape', 'The component could not validate the saved state.');
  }
  return start(data as T, fromVersion === version
    ? { kind: 'restored', reason: 'matching-record', version }
    : { kind: 'migrated', reason: 'older-schema', version, fromVersion });
}

function expired(): LocalComponentStateSaveResult {
  return { ok: false, diagnostics: [{
    code: 'local.runtime.state.stale-handle', severity: 'warning',
    message: 'This component state hook is no longer mounted.',
    range: { start: 0, end: 0 }, line: 1, column: 1,
  }] };
}

/**
 * Restore a component's state without mutating storage during rendering or
 * hydration. Reconcile identity before exposing a new key or schema to callers.
 * A hook owns only its own callbacks; the host owns the underlying services.
 */
export function useComponentState<T>(
  context: LocalComponentContext,
  options: UseComponentStateOptions<T>,
): UseComponentStateResult<T> {
  const handle = context.services.state;
  const version = options.version ?? 0;
  const [state, setState] = useState(() => restore(handle, options));
  const { lease, value, loaded, error } = state;
  const reset = useRef(context.resetToken);
  const callbacks = useRef({ initial: options.initial, trace: options.onLifecycle, report: context.report });
  callbacks.current = { initial: options.initial, trace: options.onLifecycle, report: context.report };

  if (lease.key !== handle.key || lease.component !== handle.component
    || lease.componentVersion !== handle.componentVersion || lease.duplicate !== handle.duplicate
    || !Object.is(lease.version, version)) {
    // React discards this render and immediately retries with the new owner.
    setState(restore(handle, options));
  }

  const emit = useCallback((event: LocalComponentStateEvent) => {
    try { callbacks.current.trace?.(Object.freeze(event)); } catch { /* Debugging cannot block rendering. */ }
  }, []);

  useEffect(() => {
    lease.active = true;
    emit(lease.event);
    if (error && !lease.reported) {
      lease.reported = true;
      try {
        callbacks.current.report([{
          code: 'local.runtime.state.restore', message: error, severity: 'error',
          range: { ...context.content.range }, line: 1, column: 1,
        }]);
      } catch { /* Reporting cannot block rendering. */ }
    }
    return () => {
      lease.active = false;
      emit({ kind: 'released', reason: 'effect-cleanup', version: lease.version });
    };
  }, [lease, emit]);

  const { id, range: { start, end } } = context.instance;
  const position = useRef({ lease, id, start, end });
  useEffect(() => {
    const previous = position.current;
    if (previous.lease === lease && (previous.id !== id || previous.start !== start || previous.end !== end)) {
      emit({ kind: 'retained', reason: 'same-owner', version });
    }
    position.current = { lease, id, start, end };
  }, [lease, id, start, end, version, emit]);

  const write = useCallback((next: T) => {
    if (!lease.active) return expired();
    const result = handle.save(next, { version });
    if (!lease.active) return result;
    const message = result.ok ? null : result.diagnostics.map(item => item.message).join('; ');
    setState(current => current.lease !== lease || current.error === message ? current : { ...current, error: message });
    if (!result.ok) {
      try { callbacks.current.report(result.diagnostics); } catch { /* Preserve the save result. */ }
    }
    return result;
  }, [handle, lease, version]);

  const save = useCallback((next?: T) => write(next === undefined ? value : next), [write, value]);
  const clear = useCallback(() => {
    if (!lease.active) return;
    handle.clear();
    setState(current => current.lease !== lease || current.error === null ? current : { ...current, error: null });
  }, [handle, lease]);
  const setValue = useCallback((next: T) => {
    if (!lease.active) return;
    setState(current => current.lease !== lease ? current : { ...current, value: next });
    if (options.autoSave === true) write(next);
  }, [lease, options.autoSave, write]);

  useEffect(() => {
    if (reset.current === context.resetToken) return;
    reset.current = context.resetToken;
    const next = callbacks.current.initial();
    setState(current => current.lease !== lease ? current : { ...current, value: next, loaded: false, error: null });
    emit({ kind: 'initialized', reason: 'reset', version });
    if (options.autoSave === true) write(next);
  }, [context.resetToken, lease, version, options.autoSave, write, emit]);

  return { value, setValue, save, clear, loaded, error };
}

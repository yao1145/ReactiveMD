import { createLocalCompileSession } from '../../local/compilation/dispatch';
import {
  startLocalCompileWorkerWithSession, type LocalCompileWorkerScope,
  type LocalCompileWorkerControl, type LocalCompileWorkerOptions,
} from './worker-handler';

/**
 * Install the worker-side compile handler on a DedicatedWorkerGlobalScope-like
 * object. Returns a cleanup handle (ignored by existing callers) and accepts
 * `{control: 'dispose' | 'cancel-preparation'}` messages for transports that
 * prefer lifecycle messages over the handle.
 */
export function startLocalCompileWorker(
  scope?: LocalCompileWorkerScope,
  options: LocalCompileWorkerOptions = {},
): LocalCompileWorkerControl {
  return startLocalCompileWorkerWithSession(scope, options, () => createLocalCompileSession(options));
}

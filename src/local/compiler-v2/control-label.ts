import { flatNumericControls } from '../compilation/session/control-label-edit';
import { plainCompiledData } from '../transport/compiled-data';
import type { LocalCompileResult, LocalDocumentKernel } from '../types';

type Success = Extract<LocalCompileResult, { ok: true }>;

export function isFlatControlSnapshot(result: LocalCompileResult): result is Success {
  return result.ok && result.diagnostics.length === 0 && !result.recoveries?.length && flatNumericControls(result);
}

/** Copy mutable parts of a certified flat control result for a standalone caller. */
export function publishFlatControls(result: Success): Success {
  const { document } = result;
  const { source, nodes, initialState, bindings, kernel, dependencies, ...metadata } = document;
  return {
    ...result,
    diagnostics: [],
    document: {
      ...document,
      ...plainCompiledData(metadata),
      source,
      nodes: nodes.map(node => ({
        ...node, attrs: { ...node.attrs }, range: { ...node.range },
        ...(node.children && { children: [] }),
      })),
      initialState: { ...initialState },
      bindings: Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [
        key, { ...binding, nodeIds: binding.nodeIds.slice() },
      ])),
      ...(kernel && { kernel: copyKernel(kernel) }),
    },
  };
}

// The dependency record and its arrays are frozen. The kernel's binding
// attribute record is frozen too, but its individual entries are mutable.
function copyKernel(kernel: LocalDocumentKernel): LocalDocumentKernel {
  const { bindingAttributes, ...metadata } = kernel;
  return {
    ...plainCompiledData(metadata),
    ...(bindingAttributes && { bindingAttributes: Object.freeze(Object.fromEntries(
      Object.entries(bindingAttributes).map(([key, attributes]) => [key, { ...attributes }]),
    )) }),
  };
}

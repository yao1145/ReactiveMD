// Build-only exports. The one-shot grammar must use the same registry
// lowering and symbol policy as the complete semantic implementation.
export { kernelValueRules } from '../../../local/configuration/kernel-value-rules';
export { RESERVED_NAMES } from '../../../local/evaluation/expression/compile';
export { EXTRA_RESERVED } from '../../core/semantics/compiler-bindings';
export { expandSchemas } from './preset';
export { MAX_LOCAL_SDK_COMPONENTS } from '../../../sdk/manifest';
export { sha256Utf16 } from '../../../contracts/sha256-utf16';

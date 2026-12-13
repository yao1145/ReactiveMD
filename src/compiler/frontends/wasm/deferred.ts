// The standard assembly never installs extensions. Valid inputs normally
// need neither localized errors nor SDK manifest hashing. On first demand,
// the caller discards the entire private candidate and reruns the normal
// pipeline with a fresh tree and the exact original modules.
type Diagnostics = typeof import('../../../local/configuration/diagnostics');
type Manifest = typeof import('../../../sdk/manifest');
declare const __RMD_V3_SDK_LIMIT__: number;
export const MAX_LOCAL_SDK_COMPONENTS = typeof __RMD_V3_SDK_LIMIT__ === 'number' ? __RMD_V3_SDK_LIMIT__ : 0;

let diagnostics: Diagnostics | undefined;
export const needsSession = Symbol('requires-sdk-session');
let generation = 0;
const pending = Symbol('deferred-validation');

// Expression evaluators may convert thrown exceptions to diagnostics.
// A monotonic generation invalidates even a swallowed suspension.
function suspend(): never {
  generation++;
  throw pending;
}

export const diagnosticEnglish: Diagnostics['diagnosticEnglish'] = (...args) =>
  (diagnostics ?? suspend()).diagnosticEnglish(...args);
export const localDiagnosticDetails: Diagnostics['localDiagnosticDetails'] = (...args) =>
  (diagnostics ?? suspend()).localDiagnosticDetails(...args);
export const renderLocalDiagnostic: Diagnostics['renderLocalDiagnostic'] = (...args) =>
  (diagnostics ?? suspend()).renderLocalDiagnostic(...args);
// The build asserts an empty SDK map; non-default options already enter
// the ordinary session. Never guess at a requirement for a host extension.
export const localComponentRequirement: Manifest['localComponentRequirement'] = () => {
  throw needsSession;
};

export function validationEpoch() { return generation; }
export async function deferredRetry(epoch: number, error?: unknown) {
  if (generation === epoch && error !== pending) return false;
  diagnostics = await import('../../../local/configuration/diagnostics');
  return true;
}

// The macro configuration key hashes only immutable compiler settings,
// never document text. Compare the complete input string; a changed shape
// or ordering must still use the canonical digest implementation.
import { sha256Utf16 as digest } from '../../../contracts/sha256-utf16';
declare const __RMD_V3_MACRO_INPUT__: string;
declare const __RMD_V3_MACRO_KEY__: string;
export function sha256Utf16(input: string) {
  return input === __RMD_V3_MACRO_INPUT__ ? __RMD_V3_MACRO_KEY__ : digest(input);
}

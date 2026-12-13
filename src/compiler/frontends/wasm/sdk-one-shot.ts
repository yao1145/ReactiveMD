import { sanitizeLocalHtmlFragment } from '../../../local/html/html';
import { LocalSemanticCache } from '../../core/semantics/semantic-cache';
import type { SinglePassDefaults, SinglePassPublication } from '../../core/session/compiler';
import { directCompiler, type DirectCompiler } from './direct';
import { directProfile } from './profile';
import { projectOneShot, publishOneShot, usesComponents } from './one-shot';
import { evaluateOneShot } from './one-shot-semantics';
import type { WasmParser } from './wasm';

const defaults = new WeakMap<object, DirectCompiler>();

function defaultDirect(options: SinglePassDefaults) {
  let compiler = defaults.get(options);
  if (!compiler) {
    compiler = directCompiler(options, directProfile(options.schemaByName));
    defaults.set(options, compiler);
  }
  return compiler;
}

/** Injected by the public synchronous dispatcher, not by edit sessions.
 * The checked assembly is the SDK's own default, never generated host input. */
export function compileSdkOneShot(
  parser: WasmParser, source: string, records: Uint32Array, options: SinglePassDefaults,
): SinglePassPublication | undefined {
  const direct = usesComponents(source, records) ? defaultDirect(options) : undefined;
  const candidate = projectOneShot(parser, source, records, direct);
  if (!candidate) return;
  const product = publishOneShot(source, candidate, direct, options.componentConfigKey);
  if (product) return {
    publication: product.result, syntaxNodes: candidate.syntaxNodes,
    semantics: product.strategy === 'static' ? 'static' : 'evaluated',
  };

  const semantic = new LocalSemanticCache();
  semantic.begin(options.componentConfigKey);
  const publication = evaluateOneShot(source, candidate.revision, options, candidate.cold, {
    semantic, publishDependencies: true,
    display: (value, block = true) => semantic.display(value, block),
    htmlFragment: sanitizeLocalHtmlFragment,
  });
  return publication && { publication, syntaxNodes: candidate.syntaxNodes, semantics: 'evaluated' };
}

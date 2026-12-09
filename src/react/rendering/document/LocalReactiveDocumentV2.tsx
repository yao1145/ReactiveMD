import { getDefaultLocalConfig } from '../../../assemblies/default-config';
import { createCompilerV2CompileSession } from '../../../local/compiler-v2/compile-session';
import { createReactConfig } from '../../sdk';
import type { LocalReactConfig } from '../../sdk-core';
import type { LocalReactiveDocumentProps } from './LocalDocumentViewCore';
import { LocalReactiveDocumentCore } from './LocalReactiveDocumentCore';

type DefaultLocalConfig = ReturnType<typeof getDefaultLocalConfig>;
export type LocalReactiveDocumentV2Props = LocalReactiveDocumentProps & { config?: DefaultLocalConfig };

const baseConfigs = new WeakMap<DefaultLocalConfig, LocalReactConfig>();

function getBaseConfig(config: DefaultLocalConfig = getDefaultLocalConfig()): LocalReactConfig {
  let base = baseConfigs.get(config);
  if (!base) {
    base = createReactConfig(config, { components: [] });
    baseConfigs.set(config, base);
  }
  return base;
}

/**
 * Experimental V2 compiler with synchronous stock views. The server and
 * browser render the same elements before hydration, including in static mode.
 * Client-only hosts can opt into LocalReactiveDocumentV2Lazy instead.
 */
export function LocalReactiveDocumentV2({ config, ...props }: LocalReactiveDocumentV2Props) {
  const reactConfig = props.reactConfig ?? (config ? getBaseConfig(config) : undefined);
  return <LocalReactiveDocumentCore {...props} reactConfig={reactConfig}
    getBaseConfig={getBaseConfig} createCompileSession={createCompilerV2CompileSession} />;
}

import { getDefaultLocalConfig } from '../../../assemblies/default-config';
import { getLocalComponentDefinition } from '../../../assemblies/default-registry';
import { localComponentDigest } from '../../../sdk/manifest';
import type { LocalComponentDefinition } from '../../../sdk/types';
import { NumberView } from '../../../components/controls/number';
import { SliderView } from '../../../components/controls/numeric-sliders';
import { PanelView } from '../../../components/layout/panel';
import { loadDefaultComponentView } from '../../../components/default-lazy-views';
import { createCompilerV2CompileSession } from '../../../local/compiler-v2/compile-session';
import { defineReactComponent } from '../../component-api';
import { createDeferredReactConfigWithDefaults, type LocalReactConfig } from '../../sdk-core';
import type { LocalReactiveDocumentV2Props } from './LocalReactiveDocumentV2';
import { LocalReactiveDocumentCore } from './LocalReactiveDocumentCore';

type DefaultLocalConfig = NonNullable<LocalReactiveDocumentV2Props['config']>;

const baseConfigs = new WeakMap<DefaultLocalConfig, LocalReactConfig>();

function usesStockView(definition: LocalComponentDefinition): boolean {
  const stock = getLocalComponentDefinition(definition.name);
  return stock !== undefined && stock.id === definition.id && stock.version === definition.version
    && localComponentDigest(stock) === localComponentDigest(definition);
}

const eagerViews = new Map([['slider', SliderView], ['number', NumberView], ['panel', PanelView]]);

function getBaseConfig(config: DefaultLocalConfig = getDefaultLocalConfig()): LocalReactConfig {
  let base = baseConfigs.get(config);
  if (!base) {
    base = createDeferredReactConfigWithDefaults(config, {
      components: [],
      async resolver({ name, definition }) {
        const render = usesStockView(definition) ? await loadDefaultComponentView(name) : undefined;
        return render ? defineReactComponent(definition, { render }) : null;
      },
    }, config.registry.flatMap(definition => {
      const render = eagerViews.get(definition.name);
      return render && usesStockView(definition) ? [defineReactComponent(definition, { render })] : [];
    }));
    baseConfigs.set(config, base);
  }
  return base;
}

/** Client-only entry that loads stock component views on demand. */
export function LocalReactiveDocumentV2Lazy({ config, ...props }: LocalReactiveDocumentV2Props) {
  const reactConfig = props.reactConfig ?? (config ? getBaseConfig(config) : undefined);
  return <LocalReactiveDocumentCore {...props} reactConfig={reactConfig}
    getBaseConfig={getBaseConfig} createCompileSession={createCompilerV2CompileSession} />;
}

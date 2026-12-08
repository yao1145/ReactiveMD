import { getDefaultLocalConfig } from '../../../assemblies/default-config';
import { getLocalComponentDefinition } from '../../../assemblies/default-registry';
import { localComponentDigest } from '../../../sdk/manifest';
import type { LocalComponentDefinition } from '../../../sdk/types';
import { NumberView } from '../../../components/controls/number';
import { SliderView } from '../../../components/controls/numeric-sliders';
import { PanelView } from '../../../components/layout/panel';
import { loadDefaultComponentView } from '../../../components/default-lazy-views';
import { createCompilerV2SharedSession } from '../../../local/compiler-v2/compiler';
import { createLocalCompileSession } from '../../../local/compilation/session/incremental';
import { sourceChange } from '../../../local/source/source-change';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../../../local/types';
import { defineReactComponent } from '../../component-api';
import { createDeferredReactConfigWithDefaults, type LocalReactConfig } from '../../sdk-core';
import type { LocalReactiveDocumentProps } from './LocalDocumentViewCore';
import { LocalReactiveDocumentCore, type SharedCompileSession } from './LocalReactiveDocumentCore';

type DefaultLocalConfig = ReturnType<typeof getDefaultLocalConfig>;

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

function createSession(): SharedCompileSession {
  let parser: ReturnType<typeof createCompilerV2SharedSession> | undefined;
  let source = '';
  let fallback: ReturnType<typeof createLocalCompileSession> | undefined;

  function compileShared(next: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult {
    if (phase === 'final' && !options?.observer) {
      let compiled;
      if (!parser) {
        source = next;
        parser = createCompilerV2SharedSession(next, options);
        compiled = parser.compile();
      } else if (source === next) {
        compiled = parser.compile();
      } else {
        const edit = sourceChange(source, next);
        source = next;
        compiled = parser.edit(edit.from, edit.oldTo, next.slice(edit.from, edit.newTo));
      }
      if (compiled.supported) {
        const { result } = compiled;
        if (!result.ok) return { ...result, status: 'failed' };
        return { ...result, status: result.recoveries?.length ? 'recovered' : 'valid' };
      }
    }
    fallback ??= createLocalCompileSession();
    return fallback.compileShared(next, options, phase);
  }

  return {
    compile: compileShared,
    compileShared,
    dispose() {
      fallback?.dispose();
      fallback = undefined;
      parser = undefined;
      source = '';
    },
  };
}

/** Experimental source entry for the default interactive view. */
export function LocalReactiveDocumentV2({ config, ...props }:
  LocalReactiveDocumentProps & { config?: DefaultLocalConfig }) {
  const reactConfig = props.reactConfig ?? (config ? getBaseConfig(config) : undefined);
  return <LocalReactiveDocumentCore {...props} reactConfig={reactConfig}
    getBaseConfig={getBaseConfig} createCompileSession={createSession} />;
}

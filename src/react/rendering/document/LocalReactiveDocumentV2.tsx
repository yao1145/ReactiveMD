import { getDefaultLocalConfig } from '../../../assemblies/default-config';
import { getLocalComponentDefinition } from '../../../assemblies/default-registry';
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

let baseConfig: LocalReactConfig | undefined;

function getBaseConfig(): LocalReactConfig {
  return baseConfig ??= createDeferredReactConfigWithDefaults(getDefaultLocalConfig(), {
    components: [],
    async resolver({ name, definition }) {
      const render = await loadDefaultComponentView(name);
      return render ? defineReactComponent(definition, { render }) : null;
    },
  }, [
    defineReactComponent(getLocalComponentDefinition('slider')!, { render: SliderView }),
    defineReactComponent(getLocalComponentDefinition('number')!, { render: NumberView }),
    defineReactComponent(getLocalComponentDefinition('panel')!, { render: PanelView }),
  ]);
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
export function LocalReactiveDocumentV2(props: LocalReactiveDocumentProps) {
  return <LocalReactiveDocumentCore {...props} getBaseConfig={getBaseConfig} createCompileSession={createSession} />;
}

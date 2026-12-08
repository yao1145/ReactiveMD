import { getDefaultLocalConfig } from '../../../assemblies/default-config';
import { getLocalComponentDefinition } from '../../../assemblies/default-registry';
import { NumberView } from '../../../components/controls/number';
import { SliderView } from '../../../components/controls/numeric-sliders';
import { PanelView } from '../../../components/layout/panel';
import { loadDefaultComponentView } from '../../../components/default-lazy-views';
import { createCompilerV2CompileSession } from '../../../local/compiler-v2/compile-session';
import { defineReactComponent } from '../../component-api';
import { createDeferredReactConfigWithDefaults, type LocalReactConfig } from '../../sdk-core';
import type { LocalReactiveDocumentProps } from './LocalDocumentViewCore';
import { LocalReactiveDocumentCore } from './LocalReactiveDocumentCore';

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

/** Experimental source entry for the default interactive view. */
export function LocalReactiveDocumentV2(props: LocalReactiveDocumentProps) {
  return <LocalReactiveDocumentCore {...props} getBaseConfig={getBaseConfig} createCompileSession={createCompilerV2CompileSession} />;
}

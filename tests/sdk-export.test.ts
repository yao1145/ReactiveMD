import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import { captureLocalMacroState, exportLocalState } from '../src/local/runtime/state';
import { renderLocalStaticDocument } from '../src/react/server';
import { createLocalConfig } from '../src/sdk/config';
import { defineLocalComponent, localComponentDigest } from '../src/sdk/manifest';
import { defineLocalTheme } from '../src/sdk/theme';
import { createLocalExportPlan, createLocalShareableHtml, defineLocalStandaloneBundle, validateLocalExtensionRequirements } from '../src/export';
import { parseMountPayload } from '../src/standalone/payload';
import { portableCompileOptions } from '../src/local/configuration/portable-options';
import type { LocalDocument } from '../src/local/types';
import { LOCAL_STYLE_LAYER_ORDER } from '../src/themes/contract';

const component = defineLocalComponent({
  id: 'test/note', name: 'sdk-note', version: '1.0.0', protocol: 'reactive-md-component/v1', form: 'container',
  props: { title: { kind: 'string', default: 'Note' } }, children: { kind: 'markdown' },
  capabilities: { interactive: true, static: true, ssr: true, offline: true },
});
const theme = defineLocalTheme({
  id: 'test/paper', name: 'paper', version: '1.0.0', protocol: 'reactive-md-theme-1', colorSchemes: ['light', 'dark'],
  css: [{ id: 'paper.css', css: '[data-rmd-theme="paper"] { --accent: green; }' }],
});
const config = createLocalConfig({ components: [component], themes: [theme] });
const source = '<theme name="paper">\n\n<sdk-note>**Hello**</sdk-note>';
function document(): LocalDocument {
  const result = compileLocal(source, { config });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

describe('SDK portable exports', () => {
  it('preserves both legacy schemas and the new frozen configuration across payload normalization', () => {
    const legacy = [{ name: 'legacy-note', form: 'leaf' as const, props: {} }];
    expect(portableCompileOptions({ hostComponents: legacy })?.hostComponents).toEqual(legacy);
    const doc = document();
    const runtime = createLocalRuntime(doc);
    const parsed = parseMountPayload({ version: 1, target: 'doc', source, state: exportLocalState(runtime), compileOptions: { config }, extensions: doc.extensions });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.compileOptions?.config?.key).toBe(config.key);
      expect(parsed.payload.extensions).toEqual(doc.extensions);
    }
    runtime.dispose();
  });

  it('checks required component identity, version, digest and duplicate entries', () => {
    const requirements = document().extensions!;
    expect(validateLocalExtensionRequirements(requirements, config)).toEqual([]);
    expect(validateLocalExtensionRequirements(requirements, createLocalConfig())).not.toEqual([]);
    const altered = createLocalConfig({ components: [{ ...component, version: '2.0.0' }] });
    expect(validateLocalExtensionRequirements(requirements, altered)).not.toEqual([]);
    expect(validateLocalExtensionRequirements({ ...requirements, components: [...requirements.components, ...requirements.components] }, config)).not.toEqual([]);
    expect(validateLocalExtensionRequirements({ ...requirements, components: [{ ...requirements.components[0], digest: 'forged' }] }, config)).not.toEqual([]);
  });

  it('requires capabilities, the matching standalone bundle and all declared resources', () => {
    const doc = document();
    expect(createLocalExportPlan({ document: doc, config, target: 'offline' }).ok).toBe(false);
    const bundle = defineLocalStandaloneBundle('window.sdkReady = true;', config);
    expect(createLocalExportPlan({ document: doc, config, target: 'offline', bundle }).ok).toBe(true);
    const emptyBundle = defineLocalStandaloneBundle('window.sdkReady = true;', createLocalConfig());
    expect(createLocalExportPlan({ document: doc, config, target: 'offline', bundle: emptyBundle }).ok).toBe(false);
    expect(createLocalExportPlan({ document: doc, config, target: 'static', requiredResources: ['missing.css'] }).diagnostics.map(item => item.code)).toContain('local.extension.resource-missing');
    const noStatic = defineLocalComponent({ ...component, capabilities: { interactive: true, static: false, ssr: false, offline: false } });
    const restrictedConfig = createLocalConfig({ components: [noStatic], themes: [theme] });
    const result = compileLocal(source, { config: restrictedConfig });
    expect(result.ok).toBe(true);
    if (result.ok) expect(createLocalExportPlan({ document: result.document, config: restrictedConfig, target: 'static' }).diagnostics.map(item => item.code)).toContain('local.extension.export-capability');
  });

  it('collects theme CSS once, preserves order and rejects network or conflicting resources', () => {
    const doc = document();
    const plan = createLocalExportPlan({ document: doc, config, target: 'static', resources: [{id:'first.css',css:'.first { color: red; }'}, ...theme.css] });
    expect(plan.ok).toBe(true);
    expect(plan.resources.map(item => item.id)).toEqual(['first.css', 'paper.css']);
    expect(plan.css.startsWith(`${LOCAL_STYLE_LAYER_ORDER}\n`)).toBe(true);
    expect(createLocalExportPlan({ document: doc, config, target: 'static', resources: [{ id: 'remote', css: '.a{background:url(https://example.com/x)}' }] }).ok).toBe(false);
    expect(createLocalExportPlan({ document: doc, config, target: 'static', resources: [{ id: 'paper.css', css: '.different{}' }] }).ok).toBe(false);
  });

  it('exports matching requirements and CSS in both interactive and static output', () => {
    const doc = document();
    const runtime = createLocalRuntime(doc);
    const options = { document: doc, config, source, state: exportLocalState(runtime), staticMarkup:'<article>Hello</article>', css:'article{display:block}', title:'SDK' };
    const html = createLocalShareableHtml({ ...options, mode: 'interactive', bundle: defineLocalStandaloneBundle('window.sdkReady=true;', config) });
    expect(html).toContain(localComponentDigest(component));
    expect(html).toContain('test/note');
    expect(html).toContain('--accent: green');
    const staticHtml = createLocalShareableHtml({ ...options, mode:'static' });
    expect(staticHtml).toContain('reactive-md-extensions');
    expect(staticHtml).not.toContain('window.sdkReady');
    expect(() => createLocalShareableHtml({ ...options, mode:'static', staticMarkup:'<span data-rmd-extension-error="true">broken</span>' })).toThrow();
    runtime.dispose();
  });

  it('validates public and private values together in the default interactive mode', () => {
    const macroSource = [
      '<!-- reactive-md: local-draft-4 + macros -->',
      '<use macro="entry" bind-value="amount">',
      '<macro name="entry" outputs="value">',
      '<number label="Limit" bind="cap" initial="4">',
      '<number label="Amount" bind="value" initial="2" max="{{ cap }}">',
      '</macro>',
    ].join('\n');
    const compiled = compileLocal(macroSource, { config });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const runtime = createLocalRuntime(compiled.document);
    try {
      const limit = compiled.document.nodes.find(node => node.attrs?.label === 'Limit')!;
      expect(runtime.set(limit, 10)).toEqual([]);
      expect(runtime.setParameter('amount', 8)).toEqual([]);
      const macroState = captureLocalMacroState(runtime);
      const options = {
        document: compiled.document, config, source: macroSource, state: exportLocalState(runtime),
        macroState, staticMarkup: '<article>Amount 8</article>', title: 'Entry', css: '',
        bundle: defineLocalStandaloneBundle('void 0;', config),
      };
      expect(createLocalShareableHtml(options)).toContain(macroState.sourceDigest);
    } finally {
      runtime.dispose();
    }
  });

  it('uses host values to validate a rendered static export without embedding the external domain', () => {
    const externalSource = [
      '<external name="subjects" type="string-array">',
      '<select bind="subject" label="Subject" options="{{ subjects }}"></select>',
    ].join('\n');
    const exportConfig = createLocalConfig();
    const compiled = compileLocal(externalSource, { config: exportConfig });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const externalValues = { subjects: ['UnselectedDomainMember', 'Physics'] };
    const runtime = createLocalRuntime(compiled.document, { externalValues });
    try {
      expect(runtime.setParameter('subject', 'Physics')).toEqual([]);
      const rendered = renderLocalStaticDocument({ document: compiled.document, runtime });
      if (!rendered.ok) throw new Error(JSON.stringify(rendered.diagnostics));
      const options = {
        document: compiled.document, config: exportConfig, source: externalSource, state: exportLocalState(runtime),
        externalValues, staticMarkup: rendered.markup, title: 'Subjects', css: '',
      };
      const html = createLocalShareableHtml({ ...options, mode: 'static' });
      expect(html).toContain('Physics');
      expect(html).not.toContain('UnselectedDomainMember');
      expect(() => createLocalShareableHtml({ ...options, mode: 'static', externalValues: { subjects: ['Chemistry'] } }))
        .toThrow(/local.runtime.value/);
      expect(() => createLocalShareableHtml({ ...options, bundle: defineLocalStandaloneBundle('void 0;', exportConfig) }))
        .toThrow(/local.runtime.value/);
    } finally {
      runtime.dispose();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { parseLocal } from '../src/local/parsing/parser';
import {
  LOCAL_COMPONENTS,
  LOCAL_COMPONENT_NAMES,
  localComponentNames,
} from '../src/assemblies/default-schema';
import { DEFAULT_COMPONENT_VIEWS } from '../src/components/default-preset';
import type { LocalNode } from '../src/local/types';
import { DEFAULT_COMPONENT_DEFINITIONS } from '../src/presets/default-components';
import { componentSchemaFromDefinition } from '../src/sdk/registry-core';

/*
 * These literal lists are the tag sets parser.ts hardcoded before deriving
 * them from component forms. They deliberately pin the accepted local-draft-4
 * syntax: a schema form change alters which tags self-close, require a closing
 * tag or inline their content. If such a change is intended, update these
 * lists in the same change and treat it as a syntax change, not a refactor.
 */
const LEGACY_VOID = 'input textarea number slider range-slider coordinate toggle checkbox date counter timer progress edge anchor computed const external validation column'.split(' ');
const LEGACY_PAIRED = 'panel card grid tabs tab steps step accordion disclosure if else alert badge tooltip select choices radio-group multi-select quiz checklist table chart plot timeline diagram node option jump text section data-table gallery gallery-item dataset'.split(' ');
const LEGACY_INLINE = ['badge', 'tooltip', 'jump', 'text'];

const sorted = (values: readonly string[]): string[] => [...values].sort();

const findComponent = (nodes: LocalNode[], name: string): LocalNode | undefined =>
  nodes
    .flatMap((node) => [node, ...(node.children ?? [])])
    .find((node) => node.type === 'component' && node.name === name);

describe('schema component forms', () => {
  it('matches the complete schema projection of the authored preset', () => {
    for (const definition of DEFAULT_COMPONENT_DEFINITIONS) {
      expect(LOCAL_COMPONENTS[definition.name], definition.name)
        .toEqual(componentSchemaFromDefinition(definition));
    }
  });
  it('derive tag sets that match the previously hardcoded parser lists', () => {
    expect(sorted(localComponentNames('leaf'))).toEqual(sorted(LEGACY_VOID));
    expect(sorted([...localComponentNames('container'), ...localComponentNames('inline')]))
      .toEqual(sorted(LEGACY_PAIRED));
    expect(sorted(localComponentNames('inline'))).toEqual(sorted(LEGACY_INLINE));
  });

  it('group every schema component under exactly one known form', () => {
    const grouped = [
      ...localComponentNames('leaf'),
      ...localComponentNames('container'),
      ...localComponentNames('inline'),
    ];
    expect(grouped).toHaveLength(LOCAL_COMPONENT_NAMES.length);
    expect(sorted(grouped)).toEqual(sorted(LOCAL_COMPONENT_NAMES));
    for (const name of LOCAL_COMPONENT_NAMES) {
      expect(localComponentNames(LOCAL_COMPONENTS[name].form)).toContain(name);
    }
  });

  it('keeps parser tag acceptance in step with schema forms', () => {
    for (const name of localComponentNames('leaf')) {
      const selfClosed = parseLocal(`<${name} />`);
      expect(selfClosed.diagnostics.filter((entry) => entry.code.startsWith('local.tag')), name).toEqual([]);
      expect(selfClosed.nodes[0]?.name, name).toBe(name);

      const explicitlyClosed = parseLocal(`<${name}></${name}>`);
      expect(explicitlyClosed.diagnostics.map((entry) => entry.code), name).toContain('local.tag.mismatch');
    }
    for (const name of [...localComponentNames('container'), ...localComponentNames('inline')]) {
      const selfClosed = parseLocal(`<${name} />`);
      expect(selfClosed.diagnostics.map((entry) => entry.code), name).toContain('local.tag.shape');
    }
  });

  it('keeps inline content unwrapping limited to inline forms', () => {
    for (const name of localComponentNames('inline')) {
      const parsed = parseLocal(`<${name}>hello</${name}>`);
      expect(parsed.diagnostics, name).toEqual([]);
      expect(findComponent(parsed.nodes, name)?.children?.[0]?.type, name).toBe('text');
    }
    for (const name of localComponentNames('container')) {
      const parsed = parseLocal(`<${name}>hello</${name}>`);
      expect(parsed.diagnostics, name).toEqual([]);
      expect(findComponent(parsed.nodes, name)?.children?.[0]?.type, name).toBe('paragraph');
    }
  });
});

describe('schema and renderer registry coverage', () => {
  const kernelDeclarations = ['computed', 'const', 'external', 'dataset'] as const;

  it('registers every schema component in exactly one view registry', () => {
    expect(Object.keys(DEFAULT_COMPONENT_VIEWS).sort()).toEqual([...LOCAL_COMPONENT_NAMES].sort());
    for (const name of LOCAL_COMPONENT_NAMES) {
      expect(typeof DEFAULT_COMPONENT_VIEWS[name], `<${name}> has no view implementation`).toBe('function');
    }
  });

  it('shares the null placeholder only among kernel declarations', () => {
    for (const name of kernelDeclarations) {
      expect(DEFAULT_COMPONENT_VIEWS[name], `<${name}> must use the shared null placeholder`)
        .toBe(DEFAULT_COMPONENT_VIEWS.computed);
    }
    const declarations = new Set<string>(kernelDeclarations);
    for (const name of LOCAL_COMPONENT_NAMES) {
      if (declarations.has(name)) continue;
      expect(DEFAULT_COMPONENT_VIEWS[name], `<${name}> must have a real implementation`)
        .not.toBe(DEFAULT_COMPONENT_VIEWS.computed);
    }
  });
});

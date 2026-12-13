import type { LocalComponentDefinition } from '../sdk/types';
import { defaultManifestAuthoring } from './default-authoring';
import { DEFAULT_COMPONENT_NAMES, defineDefaultComponents } from './default-semantics';

/**
 * Authored assembly of the default preset.
 *
 * Semantic declarations live in `default-semantics.ts` and import nothing from
 * authoring. This module adds the portable English titles, descriptions and
 * insertion templates that editor catalogs read. Compilers that only need
 * component semantics can import the semantic module without pulling authoring
 * copy into their graph.
 */

export const DEFAULT_COMPONENT_DEFINITIONS: readonly LocalComponentDefinition[] =
  defineDefaultComponents(defaultManifestAuthoring);

export { DEFAULT_COMPONENT_NAMES };

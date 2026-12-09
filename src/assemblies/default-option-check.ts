import { readOptionCheck, type LocalOptionCheck } from '../local/configuration/options-core';
import type { LocalParserCapabilities } from '../local/parsing/parser-capabilities';
import type { LocalCompileOptions } from '../local/types';
import { DEFAULT_PRESET_ID, DEFAULT_PRESET_VERSION, localComponentConfigKey, readLocalConfig } from './default-config';
import { getLocalComponentRegistry } from './default-registry';

/** Validate the full configuration with the parser capabilities installed by the caller. */
export function readLocalCompileOptionsWithCapabilities(
  options: LocalCompileOptions | undefined,
  capabilities: LocalParserCapabilities,
): LocalOptionCheck {
  return readOptionCheck(options, {
    defaults: getLocalComponentRegistry(),
    preset: { id: DEFAULT_PRESET_ID, version: DEFAULT_PRESET_VERSION },
    defaultConfigKey: localComponentConfigKey(),
    readConfig: (value) => readLocalConfig(value),
    configKey: (config) => localComponentConfigKey(config),
    capabilities,
  });
}

import { LOCAL_ENGINE_VERSION } from '../../sdk/version';
import { LOCAL_EMBEDDING_PROFILE_VERSION } from '../configuration/embedding';
import { LOCAL_RECOVERY_STRATEGY_VERSION } from '../configuration/options-core';
import { LOCAL_SYNTAX_VERSION } from '../types';

// Persisted artifacts from the former compiler must not be served as a
// checkpoint compile even when the engine package version is unchanged.
export const LOCAL_COMPILE_CACHE_VERSION = `rmd-compile/v2:${LOCAL_ENGINE_VERSION}:${LOCAL_SYNTAX_VERSION}:${LOCAL_RECOVERY_STRATEGY_VERSION}:${LOCAL_EMBEDDING_PROFILE_VERSION}`;

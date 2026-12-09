import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const retiredSessionPath = 'src/local/compilation/session/incremental.ts';

/** Only development benchmarks may load the retired compiler, from an external checkout. */
export function externalBaselineEngine(checkout, candidate, override) {
  const historical = checkout && existsSync(join(checkout, retiredSessionPath));
  const engine = override ?? (historical ? 'v1' : 'v2');
  assert.ok(engine === 'v1' || engine === 'v2', 'Expected baseline engine v1 or v2');
  if (engine === 'v1') {
    assert.ok(historical && realpathSync(checkout) !== realpathSync(candidate),
      'The retired compiler must come from a separate historical checkout');
  }
  return engine;
}

export function usesCanonicalReactCompiler(checkout, version) {
  return version !== 'v2' || !existsSync(join(checkout, retiredSessionPath));
}

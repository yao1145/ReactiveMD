import { kernelValueRules } from '../../../local/configuration/kernel-value-rules';
import { RESERVED_NAMES } from '../../../local/evaluation/expression/compile';
import { EXTRA_RESERVED } from '../../core/semantics/compiler-bindings';
import type { DirectProfile } from './direct';
import type { SinglePassDefaults } from '../../core/session/compiler';

/** Generate the same symbol and kernel policy at build time for the cold
 * experiment and from the validated standard assembly for the public SDK. */
export function directProfile(schemas: SinglePassDefaults['schemaByName']): DirectProfile {
  const valueRules: Record<string, DirectProfile['valueRules'][string]> = {};
  const dependencyRules: Record<string, DirectProfile['dependencyRules'][string]> = {};
  for (const [name, schema] of schemas) {
    const values = kernelValueRules(schema);
    if (values.length) valueRules[name] = values;
    const self = schema.rules.find(rule => rule.kind === 'self-binding-read');
    const inline = schema.rules.some(rule => rule.kind === 'inline-math-reads');
    if (self || inline) dependencyRules[name] = {
      ...(self && { selfBinding: { mode: self.mode, ...(self.attribute && { attribute: self.attribute }) } }),
      ...(inline && { inlineMathReads: true }),
    };
  }
  return { reserved: [...new Set([...RESERVED_NAMES, ...EXTRA_RESERVED])], valueRules, dependencyRules };
}

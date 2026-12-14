// A separate, opt-in Vite build. Keep probes out of npm releases, hot paths
// and compiler declarations. Check every hook, so a refactor fails loudly
// rather than silently reporting a skipped stage as zero work.
import { parseAst } from 'vite';
import { fileURLToPath } from 'node:url';

const instrument = {
  'compiler/transport/worker-handler': { compileWithSession: '@compile', startCompileContext: '@context' },
  'compiler/core/session/compile-session': { 'SharedCompileSession.compileShared': 'session' },
  'compiler/frontends/wasm/wasm': {
    'WasmParser.write': 'wasm.write', 'WasmParser.parse': 'recordAdapter', 'WasmParser.index': 'indexAdapter',
  },
  'compiler/frontends/wasm/index': { 'CompilerV3Session.backendStats': '@memory' },
  'compiler/frontends/wasm/project': { projectRevision: 'project' },
  'compiler/frontends/wasm/tags': { inlineComponents: 'inlineTags', singleLineComponent: 'pairedTag' },
  'compiler/core/syntax/inline-parser': { parseInline: 'inline' },
  'compiler/core/syntax/component-tags': { componentTag: 'tag' },
  'compiler/core/syntax/syntax': { shiftNodes: 'shiftSyntax' },
  'compiler/core/incremental/prose-edit': { shiftNodes: 'shiftProse' },
  'compiler/core/incremental/document-edit': { shiftMarkdown: 'shiftMarkdown' },
  'compiler/core/semantics/semantic-graph': { 'SemanticGraph.invalidate': 'invalidate', 'SemanticGraph.sync': 'factSync' },
  'local/source/source-change': { sourceChange: 'diffSource' },
  'local/evaluation/expression/syntax': { lex: 'lex', 'Parser.parse': 'expression' },
};

function replaceOnce(code, before, after) {
  if (code.split(before).length !== 2) throw Error('Diagnostic anchor changed: ' + before);
  return code.replace(before, () => after);
}

export function diagnosticPlugin() {
  const probe = fileURLToPath(new URL('worker-probe.mjs', import.meta.url)).replaceAll('\\', '/');
  const expected = new Set(Object.keys(instrument));
  return {
    name: 'p4-revision-diagnostics',
    enforce: 'pre',
    transform(code, id) {
      const file = id.replaceAll('\\', '/').split('/src/').at(-1).replace(/\.ts$/, '');
      const hooks = instrument[file];
      if (!hooks) return;
      expected.delete(file);
      const ast = parseAst(code, { lang: 'ts' });
      const missing = new Set(Object.keys(hooks));
      const inserts = [];

      function wrap(name, body) {
        const stage = hooks[name];
        if (!stage || !body) return;
        if (!missing.delete(name)) throw Error('Ambiguous diagnostic hook: ' + name);
        const start = body.start + 1;
        if (stage === '@context') {
          inserts.push([start, 'target = __p4.context(target, session);']);
        } else if (stage !== '@memory') {
          const begin = stage === '@compile' ? '__p4.compile(session)' : '__p4.span(' + JSON.stringify(stage) + ')';
          inserts.push([start, 'const __endP4 = ' + begin + '; try {']);
          inserts.push([body.end - 1, '} finally { __endP4(); }']);
        }
      }
      for (const statement of ast.body) {
        const node = statement.declaration ?? statement;
        if (node.type === 'FunctionDeclaration') wrap(node.id?.name, node.body);
        if (node.type === 'ClassDeclaration') {
          for (const entry of node.body.body) {
            if (entry.type === 'MethodDefinition') wrap(node.id.name + '.' + entry.key.name, entry.value.body);
          }
        }
      }
      if (missing.size) throw Error('Missing diagnostic hooks: ' + [...missing].join(', '));
      for (const [at, value] of inserts.sort((a, b) => b[0] - a[0])) code = code.slice(0, at) + value + code.slice(at);

      if (file === 'compiler/frontends/wasm/wasm') {
        code = replaceOnce(code, 'new WebAssembly.Instance(module).exports',
          '__p4.wasm(new WebAssembly.Instance(module).exports)');
      }
      if (file === 'compiler/frontends/wasm/index') {
        code = replaceOnce(code, 'accepted: this.accepted,',
          'linearMemoryBytes: this.parser?.api.memory.buffer.byteLength, accepted: this.accepted,');
      }
      if (file === 'compiler/core/session/compile-session' && !code.includes("LocalIncrementalStats['sessionReason']")) {
        const anchor = "const timing: Snapshot['timing'] = {};";
        code = replaceOnce(code, anchor,
          "__p4.rebuild(!snapshot ? 'no-snapshot' : snapshot.key !== key ? 'options' : " +
          "snapshot.observer !== observer ? 'observer' : 'source-policy');" + anchor);
      }
      if (file === 'compiler/transport/worker-handler') {
        code = replaceOnce(code, 'state.source.slice(0, edit.from) + edit.insert + state.source.slice(edit.to)',
          '__p4.reconstruct(session, state.source, edit)');
        code = replaceOnce(code, 'session.clear();', '__p4.clear(session); session.clear();');
      }
      return { code: 'import * as __p4 from ' + JSON.stringify(probe) + ';\n' + code, map: null };
    },
    buildEnd(error) {
      if (!error && expected.size) this.error('Unvisited diagnostic modules: ' + [...expected].join(', '));
    },
  };
}

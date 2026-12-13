# Compiler ownership

Package entries live at this directory’s top level. Keep the JavaScript-only, external-Wasm and minimal compiler entry graphs separate. The local one-shot and session APIs in `src/local/compilation/` expose the default backend policy without changing the IR.

| Layer | Owns |
| --- | --- |
| `core/syntax` | Persistent source, document grammar, block checkpoints, Markdown and inline syntax. |
| `core/incremental` | Revision edits, tables, document regions and control/prose patches. |
| `core/semantics` | Shared lowering, validation services, constraint graph and semantic reuse. |
| `core/diagnostics` | Validation and trace status. |
| `core/publication` | Static IR publication, ownership and snapshot copying. |
| `core/session` | `CompilerFrontend` contract, one-shot and retained revision orchestration, streaming and recovery. |
| `frontends/javascript` | Explicit JavaScript parser construction and compatibility entry without Wasm. |
| `frontends/wasm` | Wasm module instances, scanning, projection, optional edit strategy and cold experiments. |
| `dispatch` | One-shot selection and replay of a failed Wasm session in JavaScript. |
| `transport` | Worker protocol, scheduling, serialization and patches. |

A frontend supplies a document parser and may supply a projection strategy. Rejecting a projected revision uses the shared grammar without changing the backend. A Wasm load, initialization or session failure instead selects JavaScript. The dispatcher replays the current full source, never a partially published graph.

The default synchronous `compileLocal(source)` entry and the asynchronous cold experiment share flat lowering, the guarded built-in grammar, full semantic validation and snapshot publication. Only the unconfigured one-shot path accepts a finished projection. A custom registry, limits, observers, streaming or a retained session use the normal compiler. The cold experiment may load services lazily; the public SDK supplies them synchronously. Neither an experimental timer nor a precompiled cache hit measures the first public SDK call.

`npm run check:boundaries` follows imports, re-exports and type references. Core must not reach either frontend, dispatch or transport. Neither frontend imports the other; fallback belongs to dispatch. The default assembly is restricted to the public session entry, option validation and Worker job validation. Run `npm run test:compiler-entry` after building to verify published entry and declaration graphs.

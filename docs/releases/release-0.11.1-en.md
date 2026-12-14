# ReactiveMD 0.11.1

English · [中文](release-0.11.1-ch.md)

0.11.1 is a backward-compatible patch for 0.11.0. With explicit `sourcePhase: 'final'`, successful one-shot compilations can now be written to `.rmdc`, and interactive HTML exports can embed the precompiled IR from final sessions. Streaming and partial results still cannot be sealed. Workers with a trusted precompiled loader can also restore explicit final requests and preserve session status.

The 0.11.0 public types, single-parameter function protocol and default compiler behavior are unchanged. No development-only protocols are introduced. The published `reactive-md-editor@0.4.0` remains compatible. Rebuild version-bound `.rmdc` files from source after upgrading; fall back to source compilation on a cache miss.

Install: `npm install reactive-md@0.11.1`.

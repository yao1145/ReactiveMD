# Documentation

**English** · [中文](README-ch.md)

Documents are grouped by purpose. Each topic has an English version (`-en.md`); the Chinese navigation is [README-ch.md](README-ch.md).

| Directory | Contents |
| --- | --- |
| [guides/](guides/) | Getting started |
| [reference/](reference/) | Public API, syntax, diagnostics and themes |
| [integration/](integration/) | Integration, editor, author tools and export |
| [compatibility/](compatibility/) | Compatibility, migration and source versioning |
| [development/](development/) | Architecture, performance and release checks for maintainers |
| [releases/](releases/) | Release notes |

## Start here

- **Authors**: read the [beginner guide](guides/local-guide-en.md), then the syntax reference. Runnable examples are in [examples/local](../examples/local/README.md).
- **Integrators**: check the [public API reference](reference/public-api-en.md) for every entry, then read [local mode integration](integration/local-integration-en.md). Copyable projects are in [examples/integration](../examples/integration/README.md).
- If you are upgrading, check [compatibility](compatibility/compatibility-en.md) and the release notes for your target version. The main guides cover 0.11.3.

0.11.3 preserves Rust block records across local syntax fallbacks, resolves ordered diagrams without loading ELK, and reduces initial React rendering work. Upgrading from 0.11.1 or earlier? Read the [0.11.2 release notes](releases/release-0.11.2-en.md).

## Guides

| Topic | English |
| --- | --- |
| Beginner guide | [English](guides/local-guide-en.md) |

## Reference

| Topic | English |
| --- | --- |
| Public API reference | [English](reference/public-api-en.md) |
| Local interaction syntax | [English](reference/local-interaction-syntax-en.md) |
| Diagnostics and counting | [English](reference/diagnostics-counting-en.md) |
| HTML compatibility | [English](reference/html-compatibility-en.md) |
| Theme protocol | [English](reference/theme-protocol-en.md) |

## Integration

| Topic | English |
| --- | --- |
| Local mode integration | [English](integration/local-integration-en.md) |
| Directory discovery | [English](integration/directory-discovery-en.md) |
| One-shot compilation | [English](integration/compiler-en.md) |
| Expression extensions and document functions | [English](integration/expression-extensions-en.md) |
| Standalone consumers and acceptance (P4) | [English](integration/p4-consumers-en.md) |
| Stateful components and the discount selector (P4) | [English](integration/p4-plugins-en.md) |
| Extension SDK preview | [English](integration/extension-sdk-en.md) |
| React source editor | [English](integration/editor-en.md) |
| Author tools | [English](integration/author-tools-en.md) |
| Sharing and static export | [English](integration/shareable-export-en.md) |
| PDF export (preview) | [English](integration/pdf-export-en.md) |
| Host network channels | [English](integration/network-host-en.md) |

## Compatibility and migration

| Topic | English |
| --- | --- |
| Versions and compatibility | [English](compatibility/compatibility-en.md) |
| Support matrix | [English](compatibility/support-matrix-en.md) |
| Stable public API | [English](compatibility/api-stability-en.md) |
| Deprecation and migration policy | [English](compatibility/deprecation-en.md) |
| Compatibility manifest | [JSON](https://github.com/yao1145/ReactiveMD/blob/main/docs/compatibility/compatibility-manifest.json) |
| Compatibility manifest schema | [JSON Schema](compatibility/compatibility-manifest.schema.json) |
| Source versioning | [English](compatibility/source-versioning-en.md) |

## Extension development

| Topic | English |
| --- | --- |
| Extension author tutorial (definition to offline export) | [English](integration/extension-tutorial-en.md) |
| Component plugin development | [English](integration/component-development-en.md) |
| Component development contract | [English](integration/component-development-reference-en.md) |
| Component protocol | [English](reference/component-protocol-en.md) |
| Progressive rendering and precompiled documents | [English](integration/progressive-precompiled-en.md) |
| Publishing | [English](../CONTRIBUTING.md#releasing) |

## Development

| Topic | English |
| --- | --- |
| Development index | [English](development/README-en.md) |
| Local module layout | [English](development/local-module-layout-en.md) |
| Compiler V3: architecture, dispatch and acceptance | [English](development/compiler-v3-en.md) |
| Performance overview | [English](development/performance-overview-en.md) |
| Cross-repository candidate checks | [English](development/release-matrix-en.md) |

## Releases

| Version | English |
| --- | --- |
| 0.11.3 | [English](releases/release-0.11.3-en.md) |
| 0.11.2 | [English](releases/release-0.11.2-en.md) |
| 0.11.1 | [English](releases/release-0.11.1-en.md) |
| 0.11.0 | [English](releases/release-0.11.0-en.md) |
| 0.10.1 | [English](releases/release-0.10.1-en.md) |
| 0.10.0 | [English](releases/release-0.10.0-en.md) |
| 0.9.3 | [English](releases/release-0.9.3-en.md) |
| 0.9.2 | [English](releases/release-0.9.2-en.md) |
| 0.9.1 | [English](releases/release-0.9.1-en.md) |
| 0.9.0 | [English](releases/release-0.9.0-en.md) |
| 0.8.0 | [English](releases/release-0.8.0-en.md) |
| 0.7.0 | [English](releases/release-0.7.0-en.md) |
| 0.6.1 | [English](releases/release-0.6.1-en.md) |
| 0.6.0 | [English](releases/release-0.6.0-en.md) |
| 0.5.3 | [English](releases/release-0.5.3-en.md) |
| 0.5.2 | [English](releases/release-0.5.2-en.md) |
| 0.5.1 | [English](releases/release-0.5.1-en.md) |
| 0.5.0 | [English](releases/release-0.5.0-en.md) |
| 0.4.1 | [English](releases/release-0.4.1-en.md) |
| 0.4.0 | [English](releases/release-0.4.0-en.md) |

## Related resources

- Project overview: [English](../README-en.md)
- Changelog: [English](../CHANGELOG.md)
- Contributing: [English](../CONTRIBUTING.md)
- Conformance fixtures: [examples/conformance](../examples/conformance/README.md)

When adding a topic, place the English version in the matching directory, add it here, and check local links and heading anchors.

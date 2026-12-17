# 文档导航

[English](README.md) · **中文**

文档按用途分类。每个主题都有中文版本（`-ch.md`）；英文导航见 [README.md](README.md)。

| 目录 | 内容 |
| --- | --- |
| [guides/](guides/) | 入门指南 |
| [reference/](reference/) | 公开接口、语法、诊断与主题参考 |
| [integration/](integration/) | 宿主集成、编辑器、作者工具与导出 |
| [compatibility/](compatibility/) | 版本兼容、迁移与源码版本标记 |
| [development/](development/) | 维护者使用的架构、性能与发布校验文档 |
| [releases/](releases/) | 各版本发布记录 |

0.11.3 在局部语法回退时保留 Rust 块记录，有序图解不再加载 ELK，并减少 React 首次渲染工作。从 0.11.1 或更早版本升级时，请阅读 [0.11.2 发布说明](releases/release-0.11.2-ch.md)。

## 从这里开始

- **编写文档**：先读[入门指南](guides/local-guide-ch.md)，再查语法参考；可运行的示例见 [examples/local](../examples/local/README-ch.md)。
- **接入项目**：先查[公开接口参考](reference/public-api-ch.md)确认入口，再读[本地模式集成](integration/local-integration-ch.md)；独立项目示例见 [examples/integration](../examples/integration/README-ch.md)。
- 升级前请参阅[兼容性](compatibility/compatibility-ch.md)和目标版本的发布记录。主文档适用于 0.11.3。

## 入门

| 主题 | 中文 |
| --- | --- |
| 新用户入门 | [中文](guides/local-guide-ch.md) |

## 参考

| 主题 | 中文 |
| --- | --- |
| 公开接口参考 | [中文](reference/public-api-ch.md) |
| 本地交互语法 | [中文](reference/local-interaction-syntax-ch.md) |
| 诊断与计数 | [中文](reference/diagnostics-counting-ch.md) |
| HTML 兼容 | [中文](reference/html-compatibility-ch.md) |
| 主题协议 | [中文](reference/theme-protocol-ch.md) |

## 接入

| 主题 | 中文 |
| --- | --- |
| 本地模式集成 | [中文](integration/local-integration-ch.md) |
| 目录接入 | [中文](integration/directory-discovery-ch.md) |
| 单次编译入口 | [中文](integration/compiler-ch.md) |
| 表达式扩展与文档函数 | [中文](integration/expression-extensions-ch.md) |
| 独立项目接入与验收（P4） | [中文](integration/p4-consumers-ch.md) |
| 有状态组件与折扣选择器（P4） | [中文](integration/p4-plugins-ch.md) |
| 扩展 SDK 预览 | [中文](integration/extension-sdk-ch.md) |
| React 源码编辑器 | [中文](integration/editor-ch.md) |
| 作者工具 | [中文](integration/author-tools-ch.md) |
| 分享与静态导出 | [中文](integration/shareable-export-ch.md) |
| PDF 导出（预览） | [中文](integration/pdf-export-ch.md) |
| 宿主网络通道 | [中文](integration/network-host-ch.md) |

## 兼容与迁移

| 主题 | 中文 |
| --- | --- |
| 版本与兼容性 | [中文](compatibility/compatibility-ch.md) |
| 支持矩阵 | [中文](compatibility/support-matrix-ch.md) |
| 稳定公共 API | [中文](compatibility/api-stability-ch.md) |
| 弃用与迁移政策 | [中文](compatibility/deprecation-ch.md) |
| 兼容性清单 | [JSON](https://github.com/yao1145/ReactiveMD/blob/main/docs/compatibility/compatibility-manifest.json) |
| 兼容性清单 schema | [JSON Schema](compatibility/compatibility-manifest.schema.json) |
| 源码版本标记 | [中文](compatibility/source-versioning-ch.md) |

## 扩展开发维护

| 主题 | 中文 |
| --- | --- |
| 扩展作者教程（定义到离线导出） | [中文](integration/extension-tutorial-ch.md) |
| 组件插件开发 | [中文](integration/component-development-ch.md) |
| 组件插件开发契约 | [中文](integration/component-development-reference-ch.md) |
| 组件协议 | [中文](reference/component-protocol-ch.md) |
| 首屏渐进渲染与预编译文档 | [中文](integration/progressive-precompiled-ch.md) |
| 发布流程 | [中文](../CONTRIBUTING-ch.md#发布流程) |

## 开发与维护

| 主题 | 中文 |
| --- | --- |
| 开发文档索引 | [中文](development/README-ch.md) |
| 本地模块布局 | [中文](development/local-module-layout-ch.md) |
| Compiler V3：架构、调度与验收 | [中文](development/compiler-v3-ch.md) |
| 性能测试总览 | [中文](development/performance-overview-ch.md) |
| 跨仓库候选版本校验 | [中文](development/release-matrix-ch.md) |

## 发布记录

| 版本 | 中文 |
| --- | --- |
| 0.11.3 | [中文](releases/release-0.11.3-ch.md) |
| 0.11.2 | [中文](releases/release-0.11.2-ch.md) |
| 0.11.1 | [中文](releases/release-0.11.1-ch.md) |
| 0.11.0 | [中文](releases/release-0.11.0-ch.md) |
| 0.10.1 | [中文](releases/release-0.10.1-ch.md) |
| 0.10.0 | [中文](releases/release-0.10.0-ch.md) |
| 0.9.3 | [中文](releases/release-0.9.3-ch.md) |
| 0.9.2 | [中文](releases/release-0.9.2-ch.md) |
| 0.9.1 | [中文](releases/release-0.9.1-ch.md) |
| 0.9.0 | [中文](releases/release-0.9.0-ch.md) |
| 0.8.0 | [中文](releases/release-0.8.0-ch.md) |
| 0.7.0 | [中文](releases/release-0.7.0-ch.md) |
| 0.6.1 | [中文](releases/release-0.6.1-ch.md) |
| 0.6.0 | [中文](releases/release-0.6.0-ch.md) |
| 0.5.3 | [中文](releases/release-0.5.3-ch.md) |
| 0.5.2 | [中文](releases/release-0.5.2-ch.md) |
| 0.5.1 | [中文](releases/release-0.5.1-ch.md) |
| 0.5.0 | [中文](releases/release-0.5.0-ch.md) |
| 0.4.1 | [中文](releases/release-0.4.1-ch.md) |
| 0.4.0 | [中文](releases/release-0.4.0-ch.md) |

## 相关资料

- 项目概览：[中文](../README-ch.md)
- 更新日志：[中文](../CHANGELOG-ch.md)
- 贡献指南：[中文](../CONTRIBUTING-ch.md)
- 一致性用例：[examples/conformance](../examples/conformance/README-ch.md)

新增文档时放入对应目录，在本页补充中文链接，并检查本地链接和标题锚点。

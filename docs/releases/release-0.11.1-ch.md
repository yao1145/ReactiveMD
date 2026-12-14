# ReactiveMD 0.11.1

**中文** · [English](release-0.11.1-en.md)

0.11.1 是延续 0.11.0 的补丁发行，也带上了 P4 的功能。**升级前请检查公开接口和 Worker 的配套版本。** 它不是只改内部实现的补丁。npm 和 pnpm 的 `^0.11.0` 范围允许选择 0.11.1；已锁定的安装不会自行换版。若暂时不能迁移，请将直接依赖精确固定为 `0.11.0` 并保留对应锁文件。

```sh
npm install --save-exact reactive-md@0.11.1
npm ls reactive-md
```

## 这次能做什么

- 以声明式协议 v2 定义 1–8 个有序数值参数。正文插值、`computed` 和 `const` 共用函数语义。见[表达式扩展](../integration/expression-extensions-ch.md)。
- 作者服务提供函数签名、调用范围和可校验的修复建议。插件可使用更精确的属性推导、状态迁移和生命周期观察。见[作者工具](../integration/author-tools-ch.md)、[有状态插件](../integration/p4-plugins-ch.md)。
- 修复显式 `sourcePhase: 'final'` 的单次编译结果写入 `.rmdc`、会话结果导出交互 HTML、可信 Worker 预编译加载之间的不一致。流式或未完成的结果仍不能封存。命中预编译不算冷编译。
- 公开的 `applyLocalResultPatch` 也能校验并解码内置调度器的紧凑段落补丁。紧凑提示和编码是内部细节，不是自建 Worker 应依赖的新公开协议。离线导出使用项目相对的插件与主题标识；常规开发服务器的发现路径不变。

## 迁移要点

1. **类型与声明。** 原 `documentExpressions` 字段仅表示 v1，单参数仍读 `parameter`。多参数使用 `documentExpressionsV2` 和 `parameters`，不要同时设置两种字段。P4 预览期将 v2 填入旧字段的 TypeScript 代码需要改名。直接调用会根据 offer 推导类型；若使用 `ReturnType<typeof negotiateLocalDocumentExpressions>`，新重载得到 v1/v2 联合，读参数前须按 `protocol` 缩窄。只接受旧协议的封装可显式使用 `LocalDocumentExpressionContract`。
2. **补全。** 默认补全仍只有原来的四种类型。若要函数建议，显式传第四个参数并处理 `AuthorCompletionWithFunctions` 的 `function` 分支。旧的四项字典不要直接索引扩展结果。
3. **部署与缓存。** 页面和 Worker 要从同一引擎构建，带内容哈希一起更新。`patch-v1` 只协商增量传输，不能表明旧 Worker 支持函数 v2。未确认声明时调度器报告 `local.worker.compile`，请同时刷新两端，不要猜测旧语义。按新版本重新生成 `.rmdc` 和离线 HTML；旧版缓存不命中时从源码编译。语法仍为 `local-draft-4`，无需为升级改写已有文档。
4. **配套包。** 本次仅发布引擎。npm 上的 `reactive-md-editor@0.4.0` 声明的 peer 为 `^0.11.0`，可用于普通编辑，不会随引擎升级获得新版编辑器界面或替换其内置 Worker。仓库验收用的本地 Editor 构建要求 `^0.11.1`，四个私有测试包固定 `0.11.1`，都不是新的 npm 发行版。独立项目保留 0.11.0 基线锁，P4 组合另装候选归档。详见[独立消费者验收](../integration/p4-consumers-ch.md)。

```ts
import { compileLocal } from 'reactive-md';
import { completeLocalSource } from 'reactive-md/authoring';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2,
  negotiateLocalDocumentExpressions,
} from 'reactive-md/sdk';

const contract = negotiateLocalDocumentExpressions({
  target: 'document',
  protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'discount', version: '1.0.0',
    parameters: [{ name: 'price', kind: 'number' }, { name: 'rate', kind: 'number' }],
    dependencies: [], result: 'number', body: 'price * (1 - rate / 100)',
  }],
});
const options = { documentExpressionsV2: contract };
const result = compileLocal('Total: {{ discount(200, 15) }}', options);
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
const prefix = 'Total: {{ dis';
const choices = completeLocalSource(prefix, prefix.length, options, { includeFunctions: true });
const calls = choices.filter(item => item.kind === 'function');
```

示例结果为 170。v2 仅用于严格、最终文档；函数协议与编译后端的 V2、V3 无关。另见[版本与兼容性](../compatibility/compatibility-ch.md)及 [0.11.0 发布说明](release-0.11.0-ch.md)。

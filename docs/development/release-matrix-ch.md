# 三仓候选包验收

从 ReactiveMD 仓库根目录执行。需要 Node.js 22.12+、npm、Git、tar 和 Demo 测试所需的 Playwright Chromium / Edge。只在你信任的本地仓库上运行：命令会执行三个项目的构建与测试脚本。

```powershell
node scripts/verify-release-matrix.mjs . ../ReactiveMD-Editor ../ReactiveMD-Demo
```

脚本分别锁定三仓的 HEAD 和 Git 树，不读取未提交改动。所有安装、重锁、试验和打包都在输出的系统临时目录中完成，不修改源仓库，不发布 npm 包，也不部署站点。已缓存依赖时可先设置 `$env:npm_config_offline='true'`。检查结束后可按输出路径保留证据或清理临时副本。

## 如何读结果

- **原版兼容轨**：使用候选引擎构建 Editor，再将两个包交给 Demo。锁文件与安装树必须指向相同的实际字节。保留三份原始私有测试夹具和 Tetris 的旧范围断言；先确认严格安装确实因旧 peer 范围受阻，再按 Demo CI 的 `--legacy-peer-deps` 验证原始测试、真实 Worker、编辑器、浏览器和离线插件。
- **精确版本试验轨**：只接受白名单中三个原始 tarball 的完整 SHA-256。仅在临时副本中将其 `peerDependencies["reactive-md"]` 改为受测的 `0.10.1`，逐项核对其他 manifest 字段、文件清单与每个有效载荷的摘要。用 `npm ci --strict-peer-deps` 安装，先验证旧范围断言按预期失败，再只调整该行，重跑单测、构建、Worker 对照与插件验证。

两轨通过表示原版夹具仍受覆盖，且限定版本的候选协议可严格安装。**原 Demo 的严格安装仍受阻**。试验包不应发布、复制回 vendor 或作为上游兼容性承诺。升级引擎、变更夹具或旧断言时，先审查新行为与白名单。

`inputs.json` 记录三仓提交、树及工具版本；`result.json` 记录两份候选包摘要和两轨结论。各阶段日志、`peer-trial.json` 和两份 `*-gate.json` 用于复核。脚本不会把本地浏览器测试计作线上发布、真机或原生 Safari 验收。

## 只核验已安装的候选包

引擎 SDK 构建完成后，提供两个 tarball 和**已经安装这两份候选包**的消费仓库目录：

```powershell
node scripts/verify-consumer-candidates.mjs engine.tgz editor.tgz ../ReactiveMD-Editor ../ReactiveMD-Demo
```

此命令只读。它核对版本、内容寻址文件名、SHA-256、npm SHA-512、根锁与安装锁、单实例，以及实际安装的编译器、Wasm、SDK 和编辑器公开入口。退出码 0 表示核验通过；1 表示包、入口或依赖树不符；2 表示候选字节一致，但仍有不兼容的引擎 peer 声明。

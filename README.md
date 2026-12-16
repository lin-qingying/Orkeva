# Orkeva

> **图原生（Graph-Native）Coding Agent 工作台** —— 用活的流程图取代一维聊天框，让「图」同时成为 Agent 的**执行视图**与**上下文结构**。

---

## 本地开发与验证

使用 Git、Node.js 22.19+（22.x）、24.x 或 26.x，以及根目录 `packageManager` 指定的 pnpm 10.15.1。服务端使用 `node:sqlite`，不以 Bun 作为等价运行环境。

```sh
pnpm install --frozen-lockfile
pnpm test       # 直接测试工作区源码，不需要先 build
pnpm typecheck  # 含测试文件
pnpm build
pnpm dev
```

开发时打开终端显示的 `workbench` 地址（默认 `http://127.0.0.1:5173/`）。找到同一终端打印的 `pairing code file` 路径，打开文件并在页面输入其中的配对码。文件内容每次配对后或每 10 分钟自动更新。

构建后也可以用 `pnpm --filter @orkeva/server start` 直接托管前端、API 和 WebSocket（默认 `http://127.0.0.1:3210/`）。仅限本机单用户，不要公开端口。自定义端口与重新连接见[启动与配对说明](docs/local-control-plane.md)。

## 核心理念

传统 Coding Agent 被困在线性对话瀑布流里：聊久了上下文腐烂、工具调用黑盒刷屏、无法优雅分叉试错。Orkeva 用两条核心原则重新设计编码 Agent 交互：

1. **活的流程图执行（Live Execution Canvas）**
   一句话启动任务，画布自动生长出节点与连线——节点呼吸思考、工具气泡实时弹出、上下文光点沿连线流动、测试失败自动长出红线与修复节点，全程一目了然。
2. **图即上下文（Graph-as-Context）**
   图不是事后画出来的日志，**连线就是上下文通道**。每个节点只接收沿入边编译而来的精准上下文（`summary` / `diff` / `files` / `error` / `full`）。删一条线等于精确遗忘噪声，拉一条线等于跨分支注入经验，从任意节点分叉即可并行探索多套方案。

---

## 文档导航

下列文档描述设计与路线图，未必都已实现。当前代码由 `apps/web`、`apps/server`、`packages/core` 与 `packages/shared` 组成。

| 文档 | 内容摘要 |
|---|---|
| [本机启动与浏览器配对](docs/local-control-plane.md) | 开发、构建后启动、自定义端口、连接与重新配对 |
| [开发计划与实施流程.md](开发计划与实施流程.md) | 项目重构总纲：定位、核心决策摘要与执行入口 |
| [docs/01-产品愿景与核心概念.md](docs/01-产品愿景与核心概念.md) | 为什么干掉聊天框、两大支柱、5 个核心领域概念、明确的反目标 |
| [docs/02-技术选型与语言对比.md](docs/02-技术选型与语言对比.md) | **全栈 TS vs Rust+React vs Python+React** 横向对比、执行底座与载体选型结论 |
| [docs/03-图即上下文设计.md](docs/03-图即上下文设计.md) | 连线五种载荷模式、Context Compiler 编译机制、画布操作上下文语义 |
| [docs/04-系统架构与执行引擎.md](docs/04-系统架构与执行引擎.md) | 4 模块精简架构、动态生长调度、原生 Agent Loop、WebSocket 动效事件流 |
| [docs/05-画布交互与视觉动效设计.md](docs/05-画布交互与视觉动效设计.md) | 空间布局、五类语义节点、核心动效规范与防混乱机制 |
| [docs/06-开发路线图与里程碑.md](docs/06-开发路线图与里程碑.md) | M0–M3 四个紧凑阶段（先做活画布手感，再通真实代码与分叉） |
| [docs/07-总控助手与活图双层编排设计.md](docs/07-总控助手与活图双层编排设计.md) | 总控助手、实体节点与空间拓扑 |

---

## 推荐技术栈速览（详见 [02-技术选型与语言对比](docs/02-技术选型与语言对比.md)）

- **全栈语言**：TypeScript 5 + pnpm Workspace（4 个精简包，前后端零摩擦共享类型）
- **画布与动效**：React + `@xyflow/react` v12 + `elkjs`（自动布局）+ Tailwind CSS v4 + Zustand + SVG 动效
- **后端与执行引擎**：Node.js + Hono + WebSocket（多模型流式响应与工具调用）
- **工作区与存储**：SQLite + `git` CLI（Diff、Checkpoint、分叉 `worktree` 隔离）
- **运行形态**：本地 Web 应用优先（零桌面壳踩坑，极速迭代手感），M3 按需封装 Tauri 2 / Electron

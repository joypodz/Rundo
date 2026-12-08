# 从目录找到对应功能

Rundo 是一个 Monorepo：服务、命令行、编辑器扩展和共享包在同一仓库中，但不是同一个运行进程。

| 目录 | 负责什么 | 从哪里读起 |
|---|---|---|
| `apps/server` | 回环 HTTP/WebSocket 服务、任务生命周期、同源页面路由及 Web API。浏览器从这里接单、审批、取消和续读状态。 | `tests/helpers/server/preview-entry.ts` 负责演练启动，可选 PostgreSQL 演练入口也位于同一测试目录，`src/app.ts` 组织接口，`src/web-channel.ts` 提供页面资源和 Web 任务查询。 |
| `apps/web` | 无独立运行服务的浏览器视图：三栏工作台、审批卡、任务画布、时间线和设置。 | `src/workspace.ts` 组织同源 HTML、CSS、JavaScript；不包含数据库或服务端鉴权。 |
| `apps/cli` | 启动本机预览，初始化令牌和工作区，诊断、提交任务、登记 Agent 声明，与 Mock 设备交互。 | `src/main.ts` 是命令入口；`src/commands/` 内按用途拆分。 |
| `packages/protocol` | 前后端共用的 Zod 校验和 TypeScript 类型，不负责提交任务或运行模型。 | `src/index.ts` 是公共入口；Agent 清单见 `src/agent.ts`，预览能力见 `src/preview-capabilities.ts`。 |
| `packages/db` | 任务、审批、租约、事件和私有产物等持久化。SQLite 默认，PostgreSQL 可另配；两者不混写。 | `src/index.ts` 是 SQLite 账本；`src/postgres-intake.ts` 和 `src/postgres-execution.ts` 分别处理 PostgreSQL 接单和执行状态。 |
| `packages/channels` | 把签名渠道事件转换为统一事件，把回执限制在原线程。当前只以合成渠道验证。 | `src/slack-ingress.ts`、`src/feishu-ingress.ts`、`src/telegram-ingress.ts` 负责入站；`src/reply-format.ts` 负责回执格式。 |
| `packages/agent-drivers` | Agent 执行契约、Node ACP 驱动与协议校验。登记过的 Agent 不会因此被执行。 | `src/index.ts` 是驱动接口，持久 Mock 位于 `tests/helpers/agent-drivers`。 |
| `apps/vscode-extension` | VS Code 侧栏、用户明确提交的编辑器选区、任务跟随和差异预览；只访问本机预览。 | `extension.cjs` 注册命令和面板；`context-preview.cjs`、`task-follow.cjs` 分别负责上下文及跟随。 |
| `test` | 单元测试、Mock 数据和小范围接口联动。不会调用真实模型或发送外部消息。 | `web-channel.test.ts` 连起网页脚本与 Mock API；`mock-channel-stop.test.ts` 验证原线程停止及重试。 |
| `scripts` | 一键 Web 示例、回环冒烟、干净工作区验收以及独立存储或传输验证。 | `web-demo.ts` 对应 `pnpm demo:web`；`smoke.ts` 对应 `pnpm smoke`。 |
| `docs` | 架构决策、功能验收边界及真实联调所需条件。 | [功能与边界](feature-status.md)、[验收说明](acceptance.md)、[联调条件](staging-validation.md)。 |

改一条 Web 工作流时，通常先改服务接口和 `packages/protocol` 的契约，再改网页控制器，并在 `test` 中覆盖相同请求重试、权限不足和断线恢复等对应场景。只改某一种存储时，要明确另一种后端是否支持同一行为。

## 三条常用阅读路线

- **改 Web 的接单或审批：** 生产任务从 `apps/web/src/runtime-assets.ts` 经 `apps/server/src/runtime-task-routes.ts` 到运行账本。旧演练由 `tests/helpers/server/legacy-preview/app.ts` 装配；`test/web-channel.test.ts` 保留既有回执、权限和续传覆盖。
- **改任务执行或选用 PostgreSQL：** `apps/server/src/execution-worker.ts` 驱动任务状态；`packages/db/src/execution-port.ts` 定义执行账本接口，SQLite 和 PostgreSQL 分别实现。PostgreSQL 需另行配置，连接失败不会回退到 SQLite。仅有状态文字时，请不要把它当成终端日志、Token 或费用。
- **改设备、渠道或托管：** 线上的帧格式由 `packages/protocol` 校验，`tests/helpers/server/legacy-preview/mock-device-socket.ts` 绑定原租约，`packages/channels` 验证合成事件，`tests/helpers/server/legacy-preview/cloud-runner` 管理模拟资源。回环冒烟从 `scripts/smoke.ts` 开始；有新云端依赖时先核对[剩余事项](v18-remaining.md)。

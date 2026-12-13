# 从目录找到对应功能

Rundo 是一个 Monorepo：服务、命令行、编辑器扩展和共享包在同一仓库中，但不是同一个运行进程。

| 目录 | 负责什么 | 从哪里读起 |
|---|---|---|
| `apps/server` | 生产 Hono 网关、运行端、数据库接入和状态通知。 | `src/gateway/` 放公开路由；`src/runtime/` 放任务运行逻辑；`src/session/`、`src/security/`、`src/bus/` 各管一块。根目录保留三个启动入口。`src/terminal/` 负责本机安装版的向导、配对和 Web 启动。 |
| `apps/web` | 只提供生产 Workspace 与聊天资源。 | `src/workspace/assets.ts`、`src/chat/assets.ts`。演练版 UI 独立位于 `tests/helpers/web/`。 |
| `apps/cli` | 真实 CLI、同机 Daemon、Agent 安装与设备中继。 | `src/production-cli.ts` 为管理入口。`launcher.mjs` 分发安装版命令，`pack.mjs` 独立打包管理和本机服务入口。`src/commands/`、`src/daemon/` 分开。 |
| `packages/protocol` | 生产 Zod 契约与运行环境校验。 | 正式包公开入口由 `package.json` 的 exports 定义；旧演练契约在 `tests/helpers/protocol/`。 |
| `packages/db` | 正式任务、审批、租约、事件与产物持久化。SQLite 默认，PostgreSQL 可选。 | `src/runtime/`、`src/tunnel/` 与 `src/schema/`；演练账本在 `tests/helpers/server/data/`。 |
| `packages/channels` | 把签名渠道事件转换为统一事件，把回执限制在原线程。当前只以合成渠道验证。 | `src/ingress/{slack,feishu,telegram}.ts` 负责入站；`src/delivery/reply-format.ts` 负责回执格式。 |
| `packages/agent-drivers` | Agent 执行契约、Node ACP 驱动与协议校验。登记过的 Agent 不会因此被执行。 | `src/index.ts` 是驱动接口，持久 Mock 位于 `tests/helpers/agent-drivers`。 |
| `apps/vscode-extension` | 私有 VS Code 入口。用户明确确认本机端口后，用浏览器打开生产聊天页；也可在 POSIX 上经本机 Daemon 查询指定任务的只读状态。 | `extension.cjs`；原预览验证夹具放在 `tests/helpers/vscode-preview/`。 |
| `tests` | 统一的根测试目录；旧演练不进入生产依赖；默认 `pnpm test` 运行单元与集成项目，真实 Agent 项目另行运行。 | `tests/unit/`（契约套件见 `tests/unit/contract/`）、`tests/helpers/`、`tests/smoke/`。 |
| `scripts` | 统一 Web 开发启动器、干净工作区验收及其它专用验证。 | `dev.mjs` 对应 `pnpm dev`；回归测试与测试夹具在 `tests/`。 |
| `docs` | 架构决策、功能验收边界及真实联调所需条件。 | [功能与边界](feature-status.md)、[验收说明](acceptance.md)、[联调条件](staging-validation.md)。 |

改一条 Web 工作流时，通常先改服务接口和 `packages/protocol` 的契约，再改网页控制器，并在 `tests` 中覆盖相同请求重试、权限不足和断线恢复等对应场景。只改某一种存储时，要明确另一种后端是否支持同一行为。

## 三条常用阅读路线

- **改 Web 的接单或审批：** 生产任务从 `apps/web/src/workspace/assets.ts` 经 `apps/server/src/gateway/task-routes.ts` 到运行账本。旧演练由 `tests/helpers/server/legacy-preview/app.ts` 装配；`tests/unit/contract/web-channel.test.ts` 保留既有回执、权限和续传覆盖。
- **改任务执行或选用 PostgreSQL：** `apps/server/src/runtime/execution-worker.ts` 驱动任务状态；`packages/db/src/runtime/execution-port.ts` 定义执行账本接口，SQLite 和 PostgreSQL 分别实现。PostgreSQL 需另行配置，连接失败不会回退到 SQLite。仅有状态文字时，请不要把它当成终端日志、Token 或费用。
- **改设备、渠道或托管：** 线上的帧格式由 `packages/protocol` 校验，`tests/helpers/server/legacy-preview/mock-device-socket.ts` 绑定原租约，`packages/channels` 验证合成事件，`tests/helpers/server/legacy-preview/cloud-runner` 管理模拟资源。回环冒烟从 `scripts/smoke.ts` 开始；有新云端依赖时先核对[剩余事项](v18-remaining.md)。

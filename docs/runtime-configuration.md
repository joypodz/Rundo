# 生产启动配置

生产 Workspace 固定在 `/`，纯对话在 `/chat`；任务 API 仍在 `/v1/runtime/`。旧 URL 不会隐式回退到演练，`pnpm demo:web` 单独在回环的测试服务上运行。

| 变量 | 作用 |
| --- | --- |
| `RUNDO_HOME` | 本机运行端私有绝对目录。设置时覆盖 JSON 的 `directory`；CLI 的旧 `RUNDO_DAEMON_DIR` 仍兼容，同设时必须一致。 |
| `RUNDO_PORT` | 本机回环监听端口，1–65535。设置时覆盖 JSON 的 `port`；未设置时使用文件值。CLI 可用它指定同机运行端端口。 |
| `RUNDO_DB_URL` | SQLite 默认使用私有目录中的 `runtime.sqlite`；可用同目录 `file:///…` 数据库路径覆盖。PostgreSQL 需明确启动其生产入口，URL 可来自变量或 JSON；远程 PostgreSQL 使用 `sslmode=verify-full`。 |
| `RUNDO_REDIS_URL` | 可选，仅在 PostgreSQL 生产入口与独立 `RUNDO_STATEBUS_NAMESPACE` 一起配置。非回环连接用受信任的 `rediss://`。旧 `REDIS_URL` 兼容，但不能给出不同的值。 |
| `RUNDO_PLUGINS_DIR` | 可选，指定可信扩展目录的绝对路径。仍执行目录所有权和存取检查。 |

从 `packages/protocol` 的 `runtime-environment` 入口统一校验。错误只显示配置项，不输出 URL 内容或凭据。默认 SQLite 不依赖外部服务；配置错误不会改用另一个后端。把 URL 和令牌保留在当前用户的私有配置中，不提交到仓库。

所有工作区基于 `tsconfig.base.json`：生产源码使用 `strict` 与 `noUncheckedIndexedAccess`。`pnpm typecheck` 也检查测试及验证脚本；历史夹具暂保留原来的严格基线，不用它来放宽生产配置。全量回归入口是 `pnpm check` 与 `pnpm smoke`。

# 生产启动配置

生产 Workspace 固定在 `/`，纯对话在 `/chat`；任务 API 仍在 `/v1/runtime/`。旧 URL 不会隐式回退到演练。源码开发统一用 `pnpm dev`；测试夹具不由生产入口提供。

| 变量 | 作用 |
| --- | --- |
| `RUNDO_HOME` | 本机运行端私有绝对目录。设置时覆盖 JSON 的 `directory`；CLI 的旧 `RUNDO_DAEMON_DIR` 仍兼容，同设时必须一致。 |
| `RUNDO_PORT` | 本机回环监听端口，1–65535。设置时覆盖 JSON 的 `port`；未设置时使用文件值。CLI 可用它指定同机运行端端口。 |
| `RUNDO_DB_URL` | SQLite 默认使用私有目录中的 `runtime.sqlite`；可用同目录 `file:///…` 数据库路径覆盖。PostgreSQL 需明确启动其生产入口，URL 可来自变量或 JSON；远程 PostgreSQL 使用 `sslmode=verify-full`。 |
| `RUNDO_REDIS_URL` | 可选，仅在 PostgreSQL 生产入口与独立 `RUNDO_STATEBUS_NAMESPACE` 一起配置。非回环连接用受信任的 `rediss://`。旧 `REDIS_URL` 兼容，但不能给出不同的值。 |
| `RUNDO_PLUGINS_DIR` | 可选，指定可信扩展目录的绝对路径。仍执行目录所有权和存取检查。 |

从 `packages/protocol` 的 `runtime-environment` 入口统一校验。错误只显示配置项，不输出 URL 内容或凭据。默认 SQLite 不依赖外部服务；配置错误不会改用另一个后端。把 URL 和令牌保留在当前用户的私有配置中，不提交到仓库。

所有工作区基于 `tsconfig.base.json`：生产源码使用 `strict` 与 `noUncheckedIndexedAccess`。`pnpm typecheck` 也检查测试及验证脚本；历史夹具暂保留原来的严格基线，不用它来放宽生产配置。使用 `pnpm check` 运行类型检查和单元、集成回归，使用 `pnpm build` 构建生产产物。

## 无头 CLI 配置

Unix 上，`rundo config` 不询问、不会启动服务，适用于流水线和没有 TTY 的终端。默认配置文件为 `~/.rundo/config.json`；设置 `RUNDO_HOME` 可选择现有的私有运行目录。所有操作都只处理这个配置文件，不读项目中的 `.env`，不修改令牌、Agent 登记、服务器身份或数据库。

```sh
rundo config set RUNDO_PORT 8787
rundo config set RUNDO_DB_URL --stdin < private-db-url.txt
rundo config get RUNDO_DB_URL
rundo config import --stdin < private-config.json
rundo config list
```

- 文件接受 `RUNDO_PORT`、`RUNDO_DB_URL`、`RUNDO_REDIS_URL` 和 `RUNDO_PLUGINS_DIR`；`RUNDO_HOME` 只由进程环境（或兼容的 `RUNDO_DAEMON_DIR`）指定。未知键和无效值会在写入前拒绝。
- `list` / `get` 标注 `env`、`file` 或 `default`，连接地址总是显示为 `***`。这两类值不能直接放进 `set` 命令参数。导入文件应是独立的私有 JSON，内容为键值对象。
- 生产 Server 和 Daemon 启动时使用「进程环境 > 文件 > 既有启动默认值」；它们不会为了读配置自动安装 Agent。显式选择 PostgreSQL 入口和配置 Redis 命名空间的要求不变。
- `import` 替换文件配置，`reset` 将该文件配置清空，两者都不改变环境变量。配置以私有权限原子写入。Windows 的私有文件写入未开放。

# 生产启动配置

个人使用先看[独立 CLI](../apps/cli/INSTALL.md)。`rundo` 首次引导创建本机 SQLite 登记，已有 `server.json` 时保留原登记。开发预览默认不读该登记，需要显式 `pnpm dev --driver=registered` 才使用。以下是手工部署和高级配置。

本机 SQLite ACP 的 `server.json` 可在 `agent` 之外增加 `additionalAgents`，供 Web IM 按任务选择。请参考[登记示例、限制和停用步骤](rundo-rebuild/05-extension-guide.md)。普通 Web 快捷操作不依赖 `RUNDO_PLUGINS_DIR`，不要用受信代码目录分发用户的草稿模板。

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

## 会话编排与工具发现

本机 SQLite 可以在 `server.json` 顶层显式开启 `"orchestration": true`。普通任务不收到会话能力。选择编排时，根任务和仍可派生下一级工作的子任务需要在 ACP `session/new` 返回前完成本次连接的 [MCP 初始化](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)，并通过 [tools/list](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) 发现会话工具。已到深度上限的叶子不需要该端点。

**兼容性变化。** 先发现工具再发首条指令是 Rundo 对编排模式的额外要求。仅接收描述、只初始化、等收到首条任务才列举工具的客户端无法承担这个角色。已登记的运行端会在发送前拦住此类委派，并在任务详情说明原因。先确认适配器支持当前接入方式，或明确新建普通任务并单独批准。工具列举只证明宿主收到了目录请求，不能证明模型已经理解或一定会使用工具。

工具端点只对本次运行有效。任务处于提交阶段时可以发现目录，调用还需运行端已经挂接执行回执。授予时限 35 秒，宿主每 10 秒复查执行器授权和活动状态，最多续到从签发起 30 分钟。停止、结束、关闭、到期或撤销后不能靠客户端请求续期。子任务仍需逐个批准。等待至多 8 项、每次 1 到 10 秒，只返回获准查看的状态。实现和合成对端测试见[会话服务](../apps/server/src/session/mcp.ts)与[接入检查](../tests/integration/session-discovery.test.ts)。

## PostgreSQL 记录写入异常

本机执行器按任务顺序保存输出、工具活动、费用和终态。调度器尝试启动新任务前会等待已观察到的费用写入。一个任务的写入没有得到确认时，当前实例会暂停新工作，健康检查返回 503。已启动的其他任务可继续保存各自的记录。此时可以用原有所有者令牌打开 `/chat`，查看状态、活动、执行记录和请求取消。仍要等待执行端确认取消。其他连接已写入的停止请求只由持有对应本机句柄的进程处理。

暂停期间不要自动重发、批准新动作或用旧进程覆盖数据库。先限制该作用域其他实例的新派发，核对数据库、已发生的费用、仍在执行的任务和缺失的运行记录。保留已有数据库，处理完故障和在途动作后再受控重启。故障标记属于本进程，不会替管理员暂停整个集群。数据库不可达时，停止请求本身也可能无法记录。未持久化的结果和退出证据不能视作已完成，重启也不能证明外部动作没有发生。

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

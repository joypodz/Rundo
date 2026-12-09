# Rundo

Rundo 将任务接单、调度、状态和交付集中在控制平面。Agent 决定由谁执行，Runner 决定在哪运行，Channel 决定消息从哪来、回到哪。现在可从源码启动 **V2.2 本机运行端**，使用 SQLite 与明确登记的 ACP Agent。也可用独立的 Mock 演练体验流程，无需任何账号。两种入口不共享数据，已验和未验范围见 [V2.2 验收清单](docs/v22-acceptance-checklist.md)。

| 工作区 | 当前职责 |
|---|---|
| `apps/server` | Hono 控制平面与本机生产运行端；Mock 预览使用独立入口 |
| `apps/web` | Web Channel 的页面、样式与浏览器交互，由 Server 同源提供 |
| `apps/cli` | 生产 CLI、Agent 登记与本机 Daemon；仓库的 `pnpm rundo:mock` 另用于演练 |
| `packages/protocol` | Zod 运行时验证，渠道、Agent 连接、Runner、会话和隧道契约 |
| `packages/core` | 无运行时依赖的调度决策；现有 Server 保留账本与 Provider 执行边界 |
| `packages/db` | 默认 SQLite、可选 PostgreSQL 的任务、审批和回执存储 |
| `packages/channels` | 持久外发接口、权限复核与原线程回执分发 |
| `packages/agent-drivers` | 版本化 Driver 接口、本地 ACP stdio 驱动 |

[查看各目录的职责和入口](docs/project-layout.md) · [V2.0 迁移顺序与验收门槛](docs/v20-baseline.md) · [V1.9 ACP 协议验收记录](docs/v19-baseline.md) · [原 V1.8 Mock 验收清单](docs/v18-readiness.md)

## 本机浏览器验证 Codex（无需手写配置）

macOS / Linux，Node.js 24.4+。先在 Rundo 仓库根目录用项目固定的 pnpm 安装依赖，然后启动：

```sh
pnpm install --frozen-lockfile
npm run dev
```

- **没有服务端登记**：自动进入临时真实 Codex 验收；发现缺少 ACP 适配器时，只有终端明确确认后才将其安装到 `~/.rundo-adapters/codex`，无需全局安装。
- **已有登记，或明确设置了运行环境**：按原配置启动真实 Web 服务并监视源码。服务端源码变更会重启进程，可能打断正在执行的任务；浏览器按需刷新。坏配置不会自动转成临时验收。
- **已登记但想单独验一次 Codex**：运行 `npm run try:codex`。它不读取已有服务端登记，使用临时工作区、SQLite 和一次性入口。自定义适配器可用 `npm run try:codex -- --adapter /absolute/path/to/codex-acp`。

打开终端给的本机 `/chat` 链接（临时链接一次有效，5 分钟过期，无需抄令牌）。可以先点「检查 Codex 接入」。如果握手正常但未登录，回到终端运行 `npm run codex:login`，使用随 ACP 安装的官方 Codex 完成 [登录](https://developers.openai.com/codex/auth)，再回来检查。可以用 `npm run codex:login -- --status` 只查状态；已有官方 Codex CLI 也可以直接用 `codex login`。Rundo 不代登录，浏览器里的 Rundo 令牌也不是 Codex 登录。**点「交给 Agent」而不是「发送」**，确认测试指令后点「批准执行」；只有任务完成并能查看 Codex 的回复，才算真实验收通过。

不需要先构建、手填 `server.json`、配置 PostgreSQL/Redis，也不需要共享任何凭据。临时工作区不是操作系统沙盒；退出按 Ctrl+C，正常退出会清理此次 Rundo 临时数据，不清理 Codex 安装或登录。长期验收不希望自动重启时，用 `npm run dev:local` 启动已有登记，失败可用 `npm run doctor:local` 只读检查。

## V2.2：从源码启动本机 Web 工作台

需要 Node.js 24.4+ 和项目声明的 pnpm 版本。以下是 macOS / Linux 的回环配置；不开放公网端口，不需要 Redis、PostgreSQL 或容器。

```sh
pnpm install --frozen-lockfile
umask 077
RUNDO_HOME="$(mktemp -d)"
RUNDO_HOME="$(cd "$RUNDO_HOME" && pwd -P)"
export RUNDO_HOME
node apps/cli/src/production-cli.ts daemon init
```

**Codex 不必手写配置。** 如果已另行安装 [Codex ACP 适配器](https://github.com/agentclientprotocol/codex-acp)，在同一终端为现有的独立测试工作区登记它（入口可传适配器 npm 安装生成的 `codex-acp` 链接）：

```sh
node apps/cli/src/production-cli.ts init --web-codex /absolute/test-workspace "$(command -v codex-acp)"
```

这只生成私有 `server.json`，不会覆盖旧配置，也不会安装、传递密钥、登录或运行 Agent。接着运行下面的 Web 启动命令，不必先构建。在浏览器里先核对 ACP 握手与认证，再批准真实任务。

**其他 Agent 或手动配置：** 在 `$RUNDO_HOME/server.json` 中保存 [本机运行端配置示例](docs/v21-local-acceptance.md#2-受控的本机-agent)。将 `directory` 改为上面得到的绝对路径，`agent.root` 指向独立的测试工作区，`agent.executable` 和 `args` 指向你已安装、可信且支持 ACP v2 的适配器。路径须为无符号链接的物理路径；配置仅供当前用户读取。没有 Agent 账号时，可跳过真实 Agent 验收，运行下文的 Mock 演练。

```sh
npm run dev:local
```

它读取当前 `RUNDO_HOME` 下已有的 `server.json`，在前台打印工作台地址和 `/chat` 地址；不会打开浏览器、重新登记或自动批准任务。脱离源码目录的独立 CLI 不含 Web 服务。旧的生产 `/runtime/` 以及演练 `/web`、`/console` 不再提供。输入 `$RUNDO_HOME/local.token` 中的令牌；任务在你明确批准后才会启动，切换页面不会取消它。聊天底栏可核对权限策略和已登记 Agent 的握手、认证状态；未上报的模型或推理档位不会被猜测，也没有自动编辑或完全访问的开关。退出服务按 Ctrl+C；上面的临时目录不会自动删除，请核对后再清理。不要把配置或令牌放进仓库或发给别人。

三个入口不要混用：

- `node apps/cli/dist/rundo.mjs up --web` 启动 **Web 工作台和运行端**（需先运行 `pnpm build:cli`，且仍依赖源码目录）。旧的 `node apps/server/src/production-local-cli.ts --config …` 仍可用于显式配置路径。
- `node apps/cli/dist/rundo.mjs up --local` 启动 **同机 Daemon**，不会启动 Web；如另验 Unix socket，请用短的物理私有目录。
- `pnpm rundo:mock up --local` 启动 **仓库 Mock 演练**，不是构建后的生产 CLI。

[统一启动配置](docs/runtime-configuration.md) · [本机验收细项](docs/v21-local-acceptance.md) · [V2.2 已实现与待验证](docs/v22-acceptance-checklist.md)。构建的 CLI 是单文件产物；未验证通过外部包管理器安装。

## 调试测试替身（非日常开发入口）

安装项目依赖后运行 `pnpm demo:web`。打开终端第一行的「聊天演练」地址（`/chat`），输入本次临时令牌。按 Enter 向本机操作助手询问状态或用法，不创建任务，也不调用模型；Shift + Enter 换行。只有点「交给 Agent」才会提交待审批任务，不会自动附带前面的问答。批准后可开新对话，不会停止原有任务。需要审批收件箱、产物或设置时，从侧栏打开原工作台（`/__test/workspace`）。演练只运行 Mock，不会调用真实 Agent。退出时清理临时数据，不读取或修改你现有的 Rundo 账本。真实本机入口也区分操作问答与执行；操作问答不等于通用模型聊天。

要演练项目产物和 Agent 声明引用，运行 `pnpm demo:web --project-sample`。填入当次预览令牌，项目 ID 输入 `demo-project`，在任务内容里输入 `@` 并选中 `capsule.txt` 或 `demo-agent`。Agent 只保存为引用，不会用于执行。提交后可按项目重新打开任务查看引用。连接后，收件箱还有一份待确认计划；打开项目任务的 demo-report.md 可查看合成批注。终端会提示一份可用来验证只读预览的合成 XLSX。样例仅存在于当次临时目录，不会启动任务或读取你的文件。

## 开发、构建与验收

仓库开发使用 Node.js 24.4+ 和 `package.json` 固定的 pnpm 版本。用 `pnpm install --frozen-lockfile` 安装依赖；本地启动仍可用 `npm run`。

| 命令 | 适用场景 |
|---|---|
| `pnpm test` / `pnpm test:watch` | 跑单元和契约测试，或在开发时监视变更 |
| `pnpm test:db` | 单独跑数据库测试（使用临时数据和 PGlite，不需真实 PostgreSQL） |
| `pnpm check` | 类型检查、单元和契约测试、数据库测试 |
| `pnpm build` | 构建生产 Web 和 CLI；不启动服务，不构建演练资源 |
| `pnpm build:web` / `pnpm build:cli` | 单独生成 `apps/web/dist/assets.js` / `apps/cli/dist/rundo.mjs` |
| `pnpm smoke` | 独立运行冒烟回归，用临时目录、回环端口和仿真执行，不触碰已有数据 |
| `pnpm verify` | 交付前运行 `check`、两个构建验收和 `smoke`；每个生产产物只构建一次 |
| `pnpm verify:clean` | 在临时目录用 Git 树和冻结锁文件安装，再跑同一套 `verify` 及额外生产入口、构建后回环等验收（需要 Bash） |

`pnpm build` 不会生成独立 Web 服务。单文件 CLI 的 `up --web` 仍需仓库源码和已安装的依赖，源码开发使用 `npm run dev:local` 则无需先构建。

如需演练模拟设备，可运行 `RUNDO_MOCK_DEVICE_WS=1 pnpm rundo:mock up --local`，在另一终端运行 `pnpm rundo:mock device mock demo idle busy idle`。只向本机 SQLite Mock 预览提交有限状态，不启动或注册真实 Agent。请为每次演练使用不同节点名，或等待原模拟租约到期。如果明确启用了 `RUNDO_MOCK_REQUIRE_PAIRING=1`，可用 `pnpm rundo:mock pair mock revoke <node-id>` 撤销本机模拟配对并失效旧租约。

如需本机加密演练，在 SQLite 服务端额外设定 `RUNDO_MOCK_DEVICE_TLS_PORT`（例如 `8791`，不能与 HTTP 端口相同）、`RUNDO_MOCK_DEVICE_TLS_CERT_FILE` 和 `RUNDO_MOCK_DEVICE_TLS_KEY_FILE`。客户端运行 `device mock` 时设定同一 TLS 端口和 `RUNDO_MOCK_DEVICE_TLS_CA_FILE`，不需要服务端私钥。证书必须覆盖 IP `127.0.0.1`；私钥应为当前用户可读的 `0600` 文件。加密模式关闭普通预览端口的 WebSocket 升级；常规本机 HTTP API 保持不变，不提供公网接入。

`pnpm rundo:mock device worker <node-id> [seconds]` 可在本机等待一个 Mock 指派（最多 30 秒）。收到后只记录固定检查点，不执行命令、不读取任务正文，也不会把检查点当作实际执行结果。设备等待期间，可从 `/__test/workspace` 打开一个已批准的 Mock 任务，选择本机模拟执行端，明确点击发布指派并查询检查点。

可再启用 `RUNDO_MOCK_DEVICE_REQUIRE_GRANT=1`（必须同时启用本机 WSS 和强制配对）。用 `pnpm rundo:mock pair mock grant <node-id>` 为已配对节点签发两分钟的模拟凭证；支持轮换和撤销。客户端可通过 `RUNDO_MOCK_DEVICE_GRANT` 提供该凭证，仍须配置 TLS 端口和受信 CA。专用凭证不能访问管理员 API，也不能替代真实设备密钥。

初次在终端运行 `pnpm rundo:mock init` 会逐题引导：离线探测 Agent 命令、可选登记工作区、确认后才写入私有配置，最后自动离线体检。留空跳过工作区，最终确认默认不写入。非交互调用仍输出 JSON；可用 `--interactive` 显式要求终端。

初次使用可运行 `pnpm rundo:mock init --workspace <name> <directory>`，同时初始化本地令牌、登记你明确选择的目录，并离线探测常见 Agent 命令。不会启动 Agent、读取工作区正文或改写既有授权；同一目录与别名可安全重跑。Linux 可另外明确运行 `pnpm rundo:mock workspace read-text <name> <relative-file>`，从仍获授权的工作区读一个不超过 16 KiB 的 UTF-8 普通文件。只输出到本机终端；不自动发送给模型或网页，也不写文件。非 Linux 保留元数据预检。

预览启动后，`pnpm rundo:mock doctor --capabilities` 显示当前存储和已启用的 Mock 能力，例如是否启用了设备 WebSocket、定时任务或模拟渠道。它需要本地预览令牌，不读取 Agent 配置或发起真实执行。

本地 SQLite 预览另有 `pnpm rundo:mock pair mock issue <node-id>`、`pair mock redeem <node-id> <challenge-id> --code-stdin` 和 `pair mock status <node-id>`。签发命令显示两分钟有效的一次性模拟码；兑换只从标准输入读码，不接受命令行明文。它不会发放设备凭据。可设 `RUNDO_MOCK_REQUIRE_PAIRING=1`，让本地 HTTP 和 WebSocket 设备入口在检查预览令牌后还要求同一节点先完成模拟配对。默认不要求，PostgreSQL 预览不提供设备入口或配对。

本机 Mock 演示只需一条命令：

```sh
pnpm rundo:mock up --local
```

在相同项目目录的另一终端运行 `pnpm rundo:mock doctor`、`pnpm rundo:mock submit "模拟任务"`、`pnpm rundo:mock status <task-id>`。启动命令自动初始化令牌，只在前台监听 `127.0.0.1`，按 Ctrl+C 停止，不要通过代理公开。也可分别运行 `pnpm rundo:mock init` 和 `npm run dev:mock`。旧命令 `pnpm rundo` 仍是 Mock 兼容别名；`npm run dev` 不再运行 Mock。默认数据目录 `.rundo-local`，不会读写旧原型数据库。`init` 不启动服务，也不打印或覆盖令牌；令牌保存在数据目录下的私有文件 `local.token`。已有预览数据可用 `RUNDO_DATA_DIR` 指向原数据目录，Server 和 CLI 须使用相同目录。仍可显式提供 `RUNDO_PREVIEW_TOKEN`，此时两端使用该变量而不读取文件。

启动时设置 `RUNDO_MOCK_SCHEDULES=1` 可演练只读定时任务。使用 `pnpm rundo:mock schedule mock add <request-id> <间隔秒> <最多次数> -- <任务>`、`schedule mock list` 或 `schedule mock stop <id>`。请求标识用 UUID；相同请求可复用同一标识，列表不显示任务正文。启用后也可以在 `/__test/workspace` 页面创建、查看和停止定时任务。只生成本地 Mock 任务，不调用真实 Agent 或发送通知。

## Mock 演练范围

这套演练只验证 Mock：接单、执行、回执、取消确认、账本重开后的重连对账。SQLite 与可选 PostgreSQL 预览均使用独立 Mock 执行表，进程重启可恢复原模拟执行 ID；旧版本进程内模拟执行无法补回。这里的恢复不能证明真实 Agent 能续跑。SQLite 不等于多租户生产存储。设备配对、渠道与 Agent 均只验收了替身；真实设备、外部渠道、云沙盒、真实 Agent 和 VS Code 宿主仍未联调，也没有启用自动对外动作。外部回执在独立的回环 HTTP 替身上验证过，不代表 GitHub 或飞书已接入。

[架构决策](docs/architecture.md) · [功能与未完成边界](docs/feature-status.md) · [已验证范围与真实联调条件](docs/acceptance.md)

### Mock 审批

设置 `RUNDO_PREVIEW_APPROVAL=1` 启动时，新任务须先由所属操作者批准。任务响应含 `approval.id`、`approval.actionDigest` 和 `approval.expiresAt`。向 `POST /v1/tasks/:id/approval` 提交对应的 `approvalId`、`actionDigest` 与 `decision`（`approve` 或 `reject`）。未审批、拒绝、过期的任务不能启动。此处只授权启动一个指定的 Mock 任务，不授权真实工具调用。

本地 CLI 也支持 `pnpm rundo:mock approve <task-id>` 和 `pnpm rundo:mock reject <task-id>`。Mock 父任务运行期间，可用 `pnpm rundo:mock spawn <parent-id> <request-id> <prompt>` 创建待批子任务，再用 `pnpm rundo:mock children <parent-id>` 查看，或按子任务 ID 单独审批。同一父任务重试时请复用原请求标识。若要显式绑定产物引用，在请求标识后使用 `--artifact artifact://… --`，再写任务正文。用 `pnpm rundo:mock inputs <task-id>` 查看引用元数据，不会读取文件正文。


`pnpm rundo:mock doctor --offline` 不连接服务，只报告 Node 主版本、本地凭据是否可用，以及常见 Agent 命令是否出现在 PATH 上。不会运行这些命令，也不显示本地目录、令牌或版本。

启动后打开本机 `http://127.0.0.1:8787/__test/workspace`，可在网页输入预览令牌、提交 Mock 任务、查看状态和结果、刷新任务树与轨迹、跟随实时状态、请求取消。网页重开后可用「读取记录」找回同一操作者的 Web 任务；记录按任务 ID 分页，不展示任务正文。任务树支持查看子任务、单独审批，以及保存、预览和显式授权继承本机 Mock 文本产物。启动服务时加 `RUNDO_PREVIEW_APPROVAL=1`，也可在同一页批准或拒绝任务。令牌只保留在当前页面内存中，可手动锁定；不发送到外部渠道。也可以查看不派发的 Mock 选路计划，或运行不调用模型的短文本操作。仅在显式启用托管 Mock 后，可为当前任务演练只读预约、启动和释放，不访问真实供应商。另设 `RUNDO_MOCK_HOSTED_CREDENTIALS=1` 可演练由服务生成、短时加密且只能消费一次的合成凭据；界面不接受真实密钥。网页还可用示例路径演练安全预检。它不打开文件、不执行命令，也不给出操作授权。页面和服务均为本机预览，不要公开端口。

服务启动后也可打开本机 `http://127.0.0.1:8787/__test/console`，用任务 ID 和本地预览令牌查看只读会话树、状态和审批轨迹。令牌仅当次读取使用，不写入 URL、浏览器存储或页面输出。不显示任务正文，也不能审批或执行。


## 可选 PostgreSQL 预览

SQLite 仍是默认，不需要数据库服务。若已在本机准备独立的 PostgreSQL 17 测试库，可显式设置 `RUNDO_STORAGE_BACKEND=postgres`、`RUNDO_POSTGRES_URL`（带认证、含端口的 `postgresql://…@127.0.0.1:端口/库名`）、以及允许新建专用 schema 的 `RUNDO_POSTGRES_SCHEMA=rundo_preview`，再运行 `pnpm rundo:mock up --local`。不要使用生产库或把密码放进仓库。

此模式已验收接单、去重、状态、审批、取消与轨迹，同一个 schema 只允许运行一个 Mock 服务。PostgreSQL 支持任务树、独立子任务审批、租约和级联取消，以及私有文本产物和显式授权继承；两种后端都支持只读 MCP 工具桥；设备、Mock MCP 写入和转向仍仅在 SQLite 预览。两种后端的数据不迁移、不混写。PostgreSQL 配置或连接失败时直接停止，不会回退到 SQLite。

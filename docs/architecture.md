# 架构实施决策

使用 pnpm 单仓隔离 apps 与共享 packages。Server 持有任务记录，驱动负责远端请求和状态翻译，Channel 只做身份验证、事件归一化和回执。可选 PostgreSQL Mock 预览单独验收；多进程生产部署仍需验证权限隔离与一致性，不预先部署 Redis 或云沙盒。

- **接单与交付。** 入站按租户、渠道实例、原线程和原消息去重。任务和接单回执同一事务落库，终态和终态回执也是同一事务。回执 ID 与入站 ID 分离。参考 [DeepSeek SuperAgent 的 Source 与 Outbox 设计](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/008-cookbook.md)。外部回执另持久化发送租约和稳定回执 ID；发送前复核原渠道权限，只外发状态，不外发任务正文或模型总结。外部发送器必须证明重投不会重复发布。丢响应时退避，上限后待核对；目前只有回环 HTTP 替身，没有真实外部发送器。
- **明确执行状态。** 启动前持久化 `submitting`；远端响应丢失时只查原幂等键，不重派。真实驱动须明示是否支持可靠对账与取消。没有查询结果的任务仍待核对，并不算失败、停止或已重试。当前一任务只允许一个执行尝试；显式重试和代际栅栏后续实现。
- **通信与权限。** 设备隧道和会话工具仅启用本地 Mock 子集；真实 Runner 尚未启用。运行者只能使用服务器授权的工作区 ID；裸路径、凭据和任意命令不是隧道消息字段。真实设备配对、审批授权、租约和重连续传必须独立完成故障测试。
- **接下来的验收门槛。** 在云测试机上验收本地 Codex/Qoder 执行进程和可核对补丁；并行补一个外部渠道的独立 Mock 契约。设备隧道、托管执行与 VS Code 另设里程碑，不因为 Mock 通过就启用真实权限。
- **审批闸门。** 创建任务和待批动作同事务落库。启动许可绑定租户、操作者、唯一任务、适配器和任务内容指纹。重复同一决定是幂等的，不能改决；拒绝或过期只写一次终态回执。真实工具审批、设备连接和跨端用户映射不在此 Mock 闸门的范围。


## 开发与目录约定

- `apps/*` 是可独立启动或发布的入口，应用之间不互相导入。共享逻辑放 `packages/*`，从包声明的公开入口使用，跨包禁止用相对路径钻进对方源码。每个包声明自己的运行时依赖。
- `test/` 放行为、故障和目录边界测试，`docs/` 放设计决策。运行时数据、日志、访问令牌不进仓库。全仓使用锁文件，提交前运行 `pnpm check`。
- 注释说明难以从代码读出的原因和不变量，例如事务边界、确认丢失、权限检查和取消竞态，不复述语句。

## 声明式 Agent 接入

`pnpm rundo agent create <name>` 在当前目录独占创建 `rundo-agent.json`；`pnpm rundo agent validate [file]` 离线校验清单。清单声明驱动、运行端、能力标签、是否支持实时转向、成本级别和所需环境变量名。清单不是运行许可：校验不运行命令、不读取凭据、不连接远端、不安装依赖，也不把能力声明当成已协商能力。预览仍只执行 Mock。真实 ACP、HTTP/SSE、Webhook、插件隔离及安装流程需要单独验收。

## 持久化任务轨迹

`GET /v1/tasks/:id/trace?after=0` 与 `pnpm rundo trace <task-id> [after]` 按任务内序号读取至多 50 条状态或审批事件。使用响应的 `nextAfter` 接续读取；`hasMore` 表示还有后续页。事件与状态在同一 SQLite 事务提交，重启不丢；旧任务只补当前状态快照，不补造历史。轨迹只向所属租户和操作者返回，不持久化正文、推理、日志、摘要或审批凭据。它尚不是跨端会话树或真实 Agent 日志。

## Mock 子任务

在仅回环的 Mock 预览中，操作者可向 `POST /v1/tasks/:id/children` 提交 `{requestId, prompt}`，并用同一路径的 GET 查看直接子任务。每棵树最多 8 个子任务、2 层深度；同一个父任务与请求标识的重投不重复创建。子任务继承父任务的操作者和 Mock 驱动，须独立审批，不会向父任务的渠道额外发送回执。取消父任务或观察到父任务结束后，同一事务递归登记子任务的取消意图；子任务已启动时仍须等待执行端确认。外部渠道、真实运行环境、会话租约以及 MCP 的 send/await 不在本次验收范围。

存储以 SQLite 为单实例默认。PostgreSQL 是显式选择、功能较窄的回环预览；选定后连接失败会阻止启动，不静默改用 SQLite。

## Mock 设备租约与重放

本地预览的 `POST /v1/mock/devices` 在原有回环鉴权下处理版本 1 的 `register`、`heartbeat`、`status` 、`resume` 和 `snapshot`。设备以租户、操作者和节点 ID 隔离；连接租约三分钟，过期后新登记获得新租约，旧租约不能续期或写入。状态只允许 idle/busy，按连续序号提交，最近 64 条状态可以用游标重放；重投不重复写入，超出缓冲须先读取最新快照，再从快照游标接续。每个操作者最多 16 个有效模拟设备。这个 HTTP 入口只用于故障验收，不配对真实设备、不信任厂商 Agent、不传命令或文件，也不启动任务。

SQLite 预览明确设定 `RUNDO_MOCK_DEVICE_WS=1` 后，原生测试客户端可连接 `ws://127.0.0.1:<port>/v1/mock/devices/ws`；默认关闭，PostgreSQL 预览不提供。升级请求必须携带预览 Bearer 令牌，拒绝浏览器 Origin、转发头和 URL 令牌。首帧使用相同版本 1 消息，以 register 或携原租约的 resume/snapshot 绑定一个节点；每次状态变更仍检查持久租约。断开不注销，重连或服务重启后可按原游标续传；游标过期须先读取快照。连接、帧、速率和发送队列都有上限；只传 Mock 状态，不提供 TLS、远程访问、任务派发或真实端云隧道。

`pnpm rundo device mock <node-id> <idle|busy> ...` 使用最多 64 个内存状态的有限批次。在登记确认丢失时重复同一个登记请求；已取得租约后重连先按已确认序号重放，只接受与本地唯一未确认写入一致的记录。旧租约、冲突状态或无法证明的续传直接停止，不自动开新租约。不读取系统活动、保存离线日志、安装守护进程或连接远端。

## 模拟渠道接单

设置独立的 `RUNDO_MOCK_CHANNEL_SECRET`（64 位随机十六进制）后，回环预览提供 `POST /v1/mock/channel`。除本地预览身份外，还校验 `x-rundo-timestamp` 毫秒时间和 `x-rundo-signature`。用十六进制密钥解码为字节，对 UTF-8 前缀 `rundo/mock-channel/v1\\n<timestamp>\\n` 拼接原始请求字节计算 HMAC-SHA256，再将签名编码为 `v1=<hex>`。只接受 `{sender:"mock-sender", thread, id, text}`；租户、操作者和安装标识从服务端分配。它复用已有外部消息去重和回执账本，不会主动发送外部消息，也不兼容真实 Slack 签名。

模拟客户端可从 `GET /v1/mock/channel/receipts?thread=<thread>` 拉取原线程的状态回执，并以 `POST /v1/mock/channel/receipts/ack` 提交 `{thread,id}`。拉取不确认，重复拉取使用稳定 ID；重复确认不会再发布。两端均受本地预览身份与线程隔离约束，确认结果仅表示本地 Mock 客户端已接收，不代表向真实渠道发送。

## 回环 Agent 传输替身

`@rundo/agent-drivers/http-mock` 仅用于测试本地 HTTP 执行端的接单、按原幂等键查询、状态观察和取消确认。地址固定为 `127.0.0.1`，拒绝跳转和无效响应。当前预览仍用内置 Mock；回环替身不连接真实 Agent，也不实现厂商协议或 HTTP/SSE。

## 离线 Agent 登记

`pnpm rundo agent add <file>` 可将经过校验的清单注册到私有本地目录，`agent list` 仅显示经过校验的名称、驱动类别、运行端和能力标签。同名清单不覆盖；离线注册既不执行清单命令，也不自动选择或启用真实执行端。

`GET /v1/tasks/:id/tree` / `pnpm rundo tree <task-id>` 读取该任务及其子树的 ID、层级、运行状态和审批状态，最多九个节点。查询某个子任务时只展开其子树，不暴露祖先、同级任务、任务正文、远端标识或审批凭据。

Mock 子任务带持久化五分钟租约，所属操作者可通过 `POST /v1/tasks/:id/lease` 续期；总寿命最多三十分钟。后台到期回收与操作员取消共用同一个事务路径，先登记取消，运行中的任务仍等执行端确认。租约过期后不能恢复、再派发或再生成子任务；本次还未覆盖真实进程或根任务租约。

## 只读 VS Code 预览

`extensions/vscode` 是独立于 Node 工作区安装的 VS Code UI 扩展，不依赖其他应用内部代码。它从固定回环端口读取任务树、用编辑器 SecretStorage 保存令牌，不读取工作区内容，也没有执行或审批入口。未发布，真实 VS Code 宿主验收仍待完成。

## 受限等待

`POST /v1/tasks/:id/await` 是预览会话控制面的只读等待契约。提交 `{ids,seconds}`，只允许指定该根节点下的子任务，最多八个，最长十秒。零秒立即返回状态快照；超时返回尚未完成的状态，不能据此判定子任务失败。服务端限制单用户及全局并发等待，断开连接时回收槽位。它不向真实 Agent 或 MCP 宿主暴露，也不返回任务正文和日志。

执行端丢失确认、暂时查不到原执行或状态请求失败后，按 1、2、4 秒退避。连续第四次进入两分钟熔断，之后只领一次探测；健康观测解除熔断。SQLite 与 PostgreSQL 都保存下一次探测时间，重启不清零；重复取消只保存意图，不会绕过冷却。任务 API 在熔断时报告 `recovery.pausedUntil`，不会重派或把取消意图记成终态。

## 本地工作区授权前置检查

`pnpm rundo workspace add <name> <directory>` 只登记操作者明确选定的目录，返回不含绝对路径的工作区 ID。`workspace check <name> [relative-path]` 核对目录身份及相对路径，拒绝敏感目录、符号链接、越界和目录替换，只输出普通文件或目录的类型，不读取文件正文。目录记录存于本地私有数据目录。这是授权和诊断前置步骤，不启用真实 Runner，也不是能防止检查后路径被替换的操作系统沙箱。

## 模拟设备配对

`POST /v1/mock/pair` 接受固定版本 1 的 `issue`、`redeem` 和 `status`，仅向已经持有本地预览令牌的客户端开放。六位码绑定同一租户、操作者和节点，两分钟内有效，最多猜测五次，兑换后不能再使用。账本保存带钥校验值而不是验证码；错误次数和消费状态都能跨重启。绑定仅是 Mock 演练，不下发凭据或注册真实设备。SQLite 预览设定 `RUNDO_MOCK_REQUIRE_PAIRING=1` 后，HTTP 与 WebSocket 的每次设备操作都在写入事务中检查同一租户、操作者和节点的绑定；始终仍需本地预览令牌。开关默认关闭。

## SQLite 账本迁移

打开账本先校验应用标识和版本，不接管无关 SQLite 文件，也不降级比当前服务更新的账本。旧预览数据在一个事务中补齐租约和轨迹快照后才标记新版本；后续打开不会重复回填。此迁移只用于本地 SQLite，不代表 PostgreSQL 已实现。

## 本地 Mock 文本产物

回环预览的 `POST /v1/tasks/:id/artifacts` 接受 `{requestId,name,text}`，返回 `artifact://<id>`。只接受命名受限的文本、日志或差异样本，单件最多 16 KiB、每个任务最多八件；重复请求不再保存，内容不同时返回冲突。列表只显示元数据，下载仅向所属操作者提供纯文本附件。产物不进入外部渠道回执，不读取本地文件或外部 URL，没有跨用户分享或对象存储。

## Mock 转向请求

运行中的本地 Mock 任务可通过 `POST /v1/tasks/:id/steering` 持久化一条短文本转向意图；`GET` 只返回标识和状态。最多八次，按请求标识去重；取消任务时不再发送排队请求。执行端确认丢失时标记为待核对，不重放，也不让后续指令越过它。Mock 只确认收到了意图，不解释文本、不执行命令。

`RUNDO_STORAGE_BACKEND` 未设置时选择 SQLite，也可显式设为 `sqlite`。选择 `postgres` 时须另行提供回环连接和专用 schema；配置错误在启动前拒绝，连接错误不回退。旧 SQLite 数据不迁移。

本地预览除了只绑定回环，还拒绝非本机 Host、反向代理转发标记和跨源请求；读写 API 仍须通过预览令牌，不把回环地址本身当作身份验证。

`GET /v1/mock/capabilities` 只向已认证客户端报告当前预览进程实际启用的能力。驱动必须同时声明并实现对应方法才报告支持；清单登记不会改变运行时能力，也不会让真实提供商变成可用。

执行轮询和取消通过可异步的 `ExecutionRepository` 存储边界处理。SQLite 和可选 PostgreSQL 预览各自实现；所有执行端调用必须等存储确认相应状态转换后才发生。

外部回执分发同样支持异步领取、实时权限复核和确认；必须等数据库确认本次租约的提交，才将分发标记为完成。真实渠道尚未接入，本地分发使用替身验证。

## 只读状态流

`GET /v1/tasks/:id/events` 在同一预览鉴权下发送任务状态元数据，不发送任务正文或模型输出。按持久序号重放：客户端可带 `Last-Event-ID` 或 `after` 接续。任务进入终态后发出终态事件并关闭；每次打开最长十秒，连接数按操作者和全局限制，取消读取释放槽位。它是回环 SSE 状态流，不是远端执行协议。

## 本地标准流传输替身

参照 [ACP stdio 传输说明](https://agentclientprotocol.com/protocol/v1/transports)，`json-line-rpc` 用 UTF-8 和换行分隔 JSON-RPC 消息。限制单帧和并发，超时或断开时不会重放；不接受执行端反向权限或工具请求。本组件不启动进程，测试只连接仓库的合成子进程，不表示已经实现完整 ACP 初始化、会话或真实 Agent 适配。

`acp-probe` 只对调用方已提供的连接执行 [ACP 初始化协商](https://agentclientprotocol.com/protocol/v1/initialization)：预览仅接受 v1，汇报对方声明的能力和是否提供认证选项，不自动授权文件或终端，不创建会话，不登录。v2 或格式不符时关闭连接。验证对象仍是仓库自己的合成子进程。

`codex-probe` 实现 [Codex App Server 初始化](https://developers.openai.com/codex/app-server#initialization)的最小握手：使用无版本字段的 JSONL、先请求初始化再发 `initialized` 通知。不登录、不启动会话或模型任务，也不回显服务器配置路径。消息形状已与云端已有 CLI 生成的协议类型核对，握手只接合成子进程。

`POST /v1/mock/route` 给已认证的本地操作者预览模拟路由。请求只允许指定代理、运行端和必须满足的能力；不可用、未授权或缺少能力时不会静默降级。模拟目录目前只纳入预览实际使用的内置驱动，此调用不创建任务也不派发。

PostgreSQL 适配已单独实现回执领取与确认的 SQL 契约：事务领取使用跳过锁定行，确认必须匹配当前租约。可在一次性环境安装 [PGlite](https://pglite.dev/docs/)，以 `node scripts/postgres-outbox-proof.ts <测试依赖安装目录>` 运行 SQL 验证。嵌入式验证不等同于多进程网络部署；实际多连接持锁行为另有临时真实 PostgreSQL 验收；外部渠道和生产连接未接入。

PostgreSQL 执行仓库的 SQL 验证以 `node scripts/postgres-execution-proof.ts <测试依赖安装目录>` 运行。它单独验证审批闸门、执行领取、取消确认和终态回执原子写入；可选 PostgreSQL 预览接入了基本 HTTP 任务接口和受限子任务，但不包括真实 Agent。

PostgreSQL 接单仓库把 inbox、任务、待批动作和接单回执放在同一条原子写入中。相同消息重投读取原任务；不同操作者、内容或渠道模式不能复用同一消息标识。运行 `node scripts/postgres-intake-proof.ts <测试依赖安装目录>` 可验证故障回滚。此仓库不接管现有 SQLite 预览，不等于已完成多进程生产接入。

PostgreSQL 执行仓库还支持绑定审批 ID 与动作摘要的决策：相同结果允许重投，不能改判，过期或拒绝时在同一数据库语句中取消任务并记录终态回执。该能力由隔离 PostgreSQL 引擎验证，SQLite 仍是默认运行路径。

`scripts/postgres-concurrency-proof.ts` 是独立的双连接 PostgreSQL 验收：在临时回环库中创建随机测试 schema，验证接单和审批并发、同一任务只领取一次，以及锁住一条回执时另一连接能继续领取。它不接触运行中的业务 schema，也不代表预览已切换数据库。

PostgreSQL 仓库也已能按租户和操作者读取任务轨迹，并以有效审批、退避到期和固定分页筛选待执行任务。轨迹由任务与审批的同事务触发器产生，重新运行迁移不会重放历史。


`scripts/postgres-preview-proof.ts` 连接临时 PostgreSQL 17，验收可选 Rundo 服务启动、同 schema 排他、接单、审批和终态轨迹。只监听回环且仍使用内置 Mock。此验证不覆盖生产部署、跨机器网络、真实 Agent 或 PostgreSQL 与 SQLite 之间的数据迁移。

PostgreSQL 回环预览也能以同一受限 SSE 接口从 Last-Event-ID 重放真实持久化轨迹。SQLite 和 PostgreSQL 都用同一个状态流控制器；只读流不开启子任务或 Provider 能力。

两种存储共用只读控制台和树接口。两种存储的树接口均按已授权根节点返回有限子树元数据；已验证控制台的身份与内容边界，VS Code 真实宿主仍未验收。

`node scripts/codex-offline-handshake-proof.ts <已安装 Codex 的绝对路径>` 可在 Linux 上复验真正的 App Server 初始化。脚本使用独立网络命名空间、空凭据目录和临时工作目录；隔离不能启动时不回退。已在云端安装的 Codex CLI 上通过离线握手。继续创建只读临时线程时，当前测试环境不允许 Codex 沙箱的回环初始化，因此未通过该阶段；没有关闭或放宽沙箱绕过，也没有调用模型。

PostgreSQL 预览支持与 SQLite 相同的私有文本产物 API。数据库会在同一语句为归属任务预留一个产物名额；并发重投只占一次，同任务第九份不能通过。通过真实回环 PostgreSQL 及并发 HTTP 请求验证，没有启用对象存储或对外分享。

## Mock 会话工具桥

`/v1/mock/tasks/:root/mcp` 是本地预览的受限 JSON-RPC 工具桥，按 [MCP 生命周期](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle) 先初始化再列出工具。令牌认证之外，短时会话还绑定租户、操作者和任务根节点。当前仅提供元数据读取、轨迹重放和限时等待，不授予文件、命令、转向或真实 Agent 权限。SQLite 和可选 PostgreSQL 均支持该只读子集，等待在第一次查询前即预留并发槽位。不声明对任意 MCP 客户端或远端部署兼容。

只有操作者在本地 SQLite Mock 预览明确设置 `RUNDO_MOCK_MCP_WRITE=1`，工具桥才额外提供创建子任务、转向和取消。创建仍要完成子任务独立审批；转向和取消仅限该会话根节点之下的孩子，不能替操作者关闭根节点。该开关不授权真实 Agent，也不暴露给外部网络。

SQLite Mock 子任务创建时可显式附加最多八个产物引用。只有父任务自己的产物或已明确传入该父任务的引用可继承，提交时绑定到子任务独立审批，不读取正文或改变文件权限。引用与子任务同事务保存，重放不能换用另一组产物；inputs 接口只返回元数据。

## Slack 事件适配契约

Slack 解析器按官方[请求验证](https://docs.slack.dev/authentication/verifying-requests-from-slack/)对原始字节验签、拒绝过期请求，再核对应用、工作区、频道和已映射操作者。仅接收明确提及该机器人的消息，忽略机器人、消息编辑和普通聊天。合成事件验证了重投复用原任务、回到原线程。没有对外发布 webhook、安装真实 Slack 应用或发送 Slack 消息。

## 飞书事件适配契约

实现[飞书事件安全校验](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case)的加密事件子集：先对原始请求校验签名与时间，再按[官方 SDK](https://github.com/larksuite/node-sdk/blob/main/utils/aes-cipher.ts)的格式解密，核对 token、应用、租户、会话及操作者。仅接收已授权私聊和明确提及机器人的文本；回复若缺少确定线程根不做降级。测试使用合成密钥验证原线程与重投，不接真实凭据、明文 webhook 或真实发送。

启用本地模拟渠道后，可在同一 API 鉴权下向 `POST /v1/mock/channels/slack` 或 `/v1/mock/channels/feishu` 投送合成协议事件。它们使用独立派生密钥和固定模拟应用、用户、会话标识；验签／解密后进入真实账本的去重路径。此路径不识别部署端真实应用，不能用作对外 webhook，也不会发送消息。

两种协议替身可从各自的 receipts 路径按原线程拉取状态，并以 ack 确认固定回执 ID。错误渠道、安装实例、线程和操作者不能确认别处的回执；重复确认幂等。仍只在回环 Mock 内完成，没有 Slack／飞书 API 消息发送。

Slack 和飞书的出站格式器只生成原线程的状态回复，不持有凭据、不执行网络请求。Slack 依据 [chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/) 传 thread_ts，不假定重试幂等；飞书依据 [ReplyMessage 请求定义](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/im/v1/model.go) 绑定原消息并生成固定 uuid。飞书去重只在平台规定的一小时内有效，真实发送前仍需单独证明恢复和重试窗口。

回执持久化首次领取时间。若未来启用的提供商只承诺有限期去重，分发器在窗口边界前为请求保留超时余量；窗口已过、时钟异常或旧记录缺失首次时间时，转人工待核对，不重发。SQLite 与 PostgreSQL 均保存该时间，领取接管不会把它刷新。

飞书回复适配器可注入一个消息传输替身，收到能核对原线程的成功回执后才算发送确认。用丢确认的合成故障证明重试沿用同一 uuid。当前预览没有真实传输或租户凭据，适配器未启用；Slack 没有等价的已验证去重承诺，也未启用真实发送。

## 托管执行的离线授权计划

托管计划先用可信策略比对任务所有人、Agent、工作区和固定模板镜像。计划任务只能请求只读；交互模式须为手动任务且策略显式允许。批准摘要绑定任务内容、策略版本、镜像、最长时间和费用上限；修改任何一项或批准到期后不能沿用。此预检一律不出网、不传凭据、不留快照，拒绝无法核对的沙盒观测。它仅计算与校验计划，未接入启动路径，没有 E2B 调用、凭据注入、计费、沙盒生命周期或生产隔离证明。

SQLite 的独立 Mock 执行账本标识文件格式，不接管其他 SQLite 文件；可选 PostgreSQL 预览在其指定 schema 中使用独立 Mock 执行表，不新建 SQLite 文件。两者按原请求标识恢复同一个模拟执行，模拟完成与取消的先后顺序都能跨服务重启保存。不会编造旧版本进程内的执行结果；真实 Agent 的故障恢复仍未验证。

可选 PostgreSQL 预览支持两层、整棵树最多八个子任务，创建时锁定根节点和父节点，独立审批和租约同事务保存。过期不可续期或启动；父任务取消或进入终态时，同事务关闭排队后代并向运行后代登记取消意图。通过真实 PostgreSQL 的双连接预算、创建与父结束竞态和服务重启验证；产物的显式授权继承也受独立审批和同事务写入保护；不支持转向。

只读本地控制台可选择跟随任务轨迹约 30 秒。它通过鉴权的状态流从已验证序号接续，保留最近 50 条元数据，结束时不保存令牌。支持手动停止和重读，不显示正文、附件或执行日志。

Codex App Server 的只读执行契约按已安装 CLI 生成的类型核对线程、轮次和中断帧。只有临时线程、只读无出网沙箱和不授予反向审批的正确响应才进入下一步。响应丢失不会重复开始；中断只有匹配原线程与原轮次的终态通知才算确认。联调仅在合成子进程中发送这些帧，不启动真实 Codex 线程或调用模型。

ACP v1 离线初始化之外，单独验证了 [ACP v2 Preview 初始化](https://agentclientprotocol.com/protocol/v2/initialization) 与 [会话前台生命周期](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle)。v2 采用独立握手，不静默回落到 v1，不登录、不注入 MCP 或文件／终端权限；合成会话中，插入确认只记录消息标识，不能当作任务完成。取消是通知，前台停止原因另行观察；空闲或未知都不推定某条消息执行成功。未启用真实 ACP Agent 或进程隔离；也不自动重投结果不明的提示。

## 可选本地 Mock 定时任务

SQLite 预览只有在 `RUNDO_MOCK_SCHEDULES=1` 时才提供 `GET/POST /v1/mock/schedules` 和 `POST /v1/mock/schedules/:id/stop`。创建需要 `{requestId, mode:"readonly", prompt, intervalSeconds, maxRuns}`；间隔 5 秒至 24 小时，每个任务最多创建八次本地模拟执行。序号推进和接单同一个事务，重启不会补发一串错过的运行，前一次尚未结束也不会堆任务。停止只阻止今后接单，已生成的任务可另行取消。只接受原权限范围内的本地请求，不允许计划任务创建子任务或转向，不调用真实 Agent、定时外发或云服务。

Telegram 替身按 [Bot API](https://core.telegram.org/bots/api#setwebhook) 校验安装专用 secret header，并核对用户、会话、话题及明确的机器人命令；同一更新不允许改绑话题。回执只描述确认状态及原回复，不允许脱离原消息补发。该 secret header 不是原始正文签名；真实部署还需独立验证 HTTPS、安装和授权。没有注册 Bot 或调用 Telegram API。

设置同一个独立模拟渠道密钥时，SQLite 和可选 PostgreSQL 预览共享 Slack／飞书／Telegram 的本地协议接单、拉取和确认接口。PostgreSQL 的模拟确认和真实回执领取互斥：已有发送租约或尝试的记录不能被模拟确认。Telegram 更新键在安装内唯一，原话题不可改绑。两种后端均未发送真实消息。

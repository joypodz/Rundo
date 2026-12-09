# Rundo 联调前置条件

当前验收对象是私有仓库里的 Mock 预览，不是生产部署。SQLite 是本机默认后端；仅在明确指定时连接独立 PostgreSQL 测试库。不要为了真实渠道联调，把默认回环预览直接发布出去。

先在**独立测试环境**、干净副本中运行：

```sh
bash scripts/verify-clean-preview.sh --mock-transports
node scripts/staging-readiness.ts
```

第二条命令只探测已装的命令和编辑器入口，并在支持的 Linux 上用 Bubblewrap 运行固定的空操作。不会安装软件、读取 Agent 登录状态、运行模型、启动编辑器或访问渠道。即使返回 `no-op-passed`，也只证明基础隔离可启动，不代表真实 Agent 可安全执行；`blocked` 时不要关闭安全限制来使测试通过。

如果在验收流水线中要把某些前置条件列为必需，可以显式重复传入 `--require`：

```sh
node scripts/staging-readiness.ts --require linux-isolation --require editor-host
```

缺少任一已要求的条件时退出码为 2，同时输出 `missingRequired`，便于按结果停止。还可检查 `agent-command`，但它只说明找到了候选命令，**不代表已登录、已授权或可执行真实任务**。无 `--require` 时只报告探测结果。

| 下一阶段 | 最小条件 | 通过标准 |
|---|---|---|
| Agent 与本地隔离 | 可启动独立网络及文件系统隔离的 Linux；一个已授权测试 Agent；一次性工作区 | 合成任务不访问工作区外；断线后找回原执行，撤回有实际确认 |
| 私有设备入口 | 单独测试节点、非公网端点、可撤销测试凭据和证书 | 服务重启后原租约有序续传；撤销后旧证书或旧租约不能继续 |
| 聊天渠道 | 单独授权的测试机器人及指定测试频道或话题 | 只回复原线程；重复入站不重复执行；回执不明不盲目重送 |
| VS Code | 具备桌面宿主的测试环境 | 本机令牌导入、任务树和跟随、断线以及忘记令牌后不再读取，在真实编辑器中通过 |
| 托管沙盒 | 单独授权的测试项目、固定模板、明确费用上限 | 禁止未授权出网；结束或超时后回收；记录实际计费和凭据销毁证据 |

## 单独验证 VS Code，不依赖真实 Agent

真实 VS Code 宿主可与同一测试机上的回环 Mock 后端联调；它不需要 Linux Agent 隔离通过，也不需要模型、沙盒或渠道凭据。这项联调仍需一个已授权的独立桌面测试机，或支持正常 Electron 安全配置及显示服务的 Linux 测试机。

1. 对于放在非系统路径的测试编辑器，可运行 `node scripts/staging-readiness.ts --editor-executable /absolute/path/to/code --require editor-host`。探测只检查指定常规文件的可执行权限和显示环境标志，不运行、不打印路径，也不证明实际宿主已经启动。
2. 使用批准的编辑器版本，配合全新的临时用户数据、扩展目录和合成工作区。旧扩展预览夹具使用宿主验收脚本创建的回环服务，临时令牌只在测试机本地导入。使用 [VS Code 扩展测试说明](https://code.visualstudio.com/api/working-with-extensions/testing-extension) 的 Extension Development Host，或在 [无头 Linux CI](https://code.visualstudio.com/api/working-with-extensions/continuous-integration) 由测试机提供显示；不要关闭编辑器沙盒或工作区信任。
在已经限制为仅回环通信、具备正常 Electron 安全配置的独立 Linux 测试机，可用这个测试入口：

```sh
node scripts/vscode-host-proof.ts --editor-executable /absolute/canonical/path/to/code --isolated-runner
```

入口不下载编辑器、不安装扩展，也不会关闭沙盒。它启动临时本机 Mock，在使用隔离配置的空编辑器窗口尝试验证实际宿主激活、命令注册、扩展读取器经回环加载任务树和跟随状态。先用 `--help` 查看参数。此自动检查**不代替**真实界面中的令牌导入、SecretStorage 或视觉确认；没有合适的独立测试机时，只能运行带合成宿主的单元测试。

正式执行前，先跑 `node scripts/vscode-host-proof.ts --preflight --isolated-runner --editor-executable /absolute/canonical/path/to/code`。找不到候选时可以省略 `--editor-executable`，仍能收集固定类别的诊断。预检不会启动程序、Mock 服务或显示服务，只检查非 root Linux、显示环境标志、临时私有 Unix 套接字绑定和给定路径的可执行普通文件。输出不包含显示值、候选路径或错误原文。即使 `readyForOperatorCheck` 为真，也要在运行前另行核实显示确实独立、编辑器来自可信安装；预检不验证这些，也不是实际宿主结果。Linux 无头环境可参照 [VS Code 官方 CI 指南](https://code.visualstudio.com/api/working-with-extensions/continuous-integration)使用专用测试显示。

本次云端为非 root；无测试显示、无已验证的编辑器候选，Node 私有临时套接字绑定被拒绝，独立原生 AF_UNIX 检查也返回权限拒绝。没有启动真实宿主、改用 TCP 显示或降低沙箱。实际宿主仍待具备独立显示和私有 IPC 的云运行机。

3. 在实际宿主验证任务树、实时跟随及断开后续读；执行「忘记令牌」后核对不再读取任务，再退出并清理两个临时环境。记录 Git 树、编辑器版本及通过的动作，不记录令牌或任务正文。没有实际启动证据时，只标为 Mock 编辑器验收。

先做 Agent＋工作区隔离和真实编辑器测试，不要求一开始就有所有渠道账号。密钥只注入测试环境的凭据管理设施，不放进聊天、仓库或验收日志。未经明确授权，不加入真实会话、不发送测试消息、不分配付费资源。

## Codex 只读契约的独立 Mock 联调

`node --test tests/unit/contract/codex-mock-driver.test.ts` 用合成 JSON Lines 传输、独立内存 SQLite 和回环 Web API 验证审批、接单、轮询和取消。已确认的回包可在同一个 Mock Driver 的本地交接丢失后补挂原执行；若 RPC 起跑回包未获确认，则保持未知，不能重发。取消只有匹配原回合的终态才会落账，对不明中断不盲目重传，不向 Web 返回模拟供应商正文或回合标识。

此 Driver 仅在验收入口注入，不切换正常预览默认驱动。不会启动 Codex、读取登录态、访问外网或执行工作区操作。回合关联只在当前实例内有效，整个进程重启不假定能找回临时回合，不代表真实 Agent 已验收。

## ACP 只读契约的独立 Mock 联调

`node --test tests/unit/contract/acp-mock-driver.test.ts` 用合成 ACP v2 传输接入同一个回环 Web 任务生命周期。公布需认证时在建 Session 前停止；未确认的提示不重发；已确认的提示只恢复原 Session，且须收到匹配的当前状态才能接受恢复。取消通知与 Session 的空闲／停止原因都不能独立证明原任务终止，因此演练保留「取消待确认」。不会启动 Qoder 或验证真实 ACP 供应商兼容性。

## 本机授权目录的只读 Web 核对

旧工作台测试夹具默认不读取工作区登记；别名可见性由回环夹具在测试中显式配置，不是生产设置。仅预览所有者可以在「设备与渠道」点击核对 CLI 已登记的别名；不提供路径、授权 ID、内容、修改或执行入口。撤销条目不再显示，目录身份或权限变化会显示不可用。启用后仍只接受已认证的直连回环，不接受模拟外部渠道的身份。

## 独立云端 Chromium 一键验收

同机准备已获准的非 root Linux 隔离运行机、预装的 Chromium（保留沙箱）及独立目录中已核对的 Playwright 或 Playwright Core 1.62.0。先构建 Web，再执行：

```sh
pnpm --filter @rundo/web build
pnpm exec node tests/helpers/web/build.ts
node scripts/web-browser-proof.ts --isolated-runner --playwright-root /absolute/approved-tools --browser /absolute/chromium
```

追加 `--synthetic-acp` 可在构建版 Web 上验收仅合成的 ACP 会话选项。它创建临时回环服务，实际 Chromium 验证模型和推理档位分别显示、同一会话更新后替换、断开后清除，并切换到独立任务再核对锁定清除。浏览器只访问该回环来源，夹具没有浏览器可调用的写设置入口；不启动真实 Qoder、不登录或执行模型调用。普通演练另外核对默认 Mock 不显示该面板。

另用 `--synthetic-acp-choice` 显式启用合成选项修改。真正 Chromium 验证在同一合成会话中先选模型（推理档不变）、再选推理档；两次都等待完整选项回执，再读取界面，不把选择当成已生效。Web 选项绑定当前任务、操作者、连接和选项版本，不暴露原会话或配置标识；跨任务、陈旧、未确认或未公布选项不能重发。默认预览仍只读。[ACP v2 参考](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v2/migration.mdx) 中的写入协议只在该合成夹具使用，不是实机 Qoder 或账号模型列表。

追加 `--synthetic-overlap` 可用真正浏览器验收：先跟随 A，保持其原 Mock 执行不结束；B 在释放 A 前获得独立接单 ID，A 继续后台运行。另一场景令 B 首次详情读取失败，重读原 ID 不会再次提交。收件箱须把 A 与 B 分到后台和待核对；锁屏清空任务上下文。浏览器输出的耗时包含界面更新，仅是运行诊断，不是 SLA。

命令不下载、不使用现有用户状态或仓库外工作区。它在临时目录里启动构建版 SQLite Mock 回环服务，使用合成令牌，拦截页面非回环请求，并在 Chromium 中检查桌面与窄屏网格、键盘引用及焦点、计划确认与任务审批、通过键盘选择新草稿默认分派且保留正在编辑的草稿、明确保存审批设置但保留原待审批任务、限制新任务树深度和新草案的模板但保留原草案、拒绝不合法的动作配额且保留已有树的限制、明确区分零额度与清除额度且不因空输入提交、任务时间线的键盘展开与同任务刷新保焦、锁定清空。只有浏览器真的执行完成才输出通过结果；它不代表人工视觉审阅、真实 Agent 或真实服务联动通过。无 Chromium、沙箱不能启用、或浏览器不能访问同一回环时停止，不开放端口修补环境。本次已在同一云端执行器用 Debian 官方签名的 Chromium 156.0.8078.79 通过上述自动验收，保留浏览器沙箱；没有开放回环。未进行人工逐像素视觉评审，也未验证真实 Agent 或外部渠道。

## 可选 PostgreSQL 的合成回环验收

只在已授权的独立 Linux 测试机，由非 root 用户使用可信 PostgreSQL 17 初始化新测试集群，限制监听 `127.0.0.1`，使用 SCRAM 与临时角色 `rundo_proof`。不要用已有业务集群或真实密码。设置 `RUNDO_PG_PROOF_PORT` 及一次性随机 `RUNDO_PG_PROOF_PASSWORD` 后运行：

```sh
node scripts/postgres-preview-proof.ts --isolated-synthetic
```

脚本核对版本、回环和测试角色，使用新随机 schema，验证同 schema 排他、连接失败不回退，以及合成 XLSX 的并发批注幂等、重启后原文件可重读且更改文件不能重用批注。进程内预览 ID 不跨重启，文件字节不写库。用完销毁测试集群。本次在云端临时 PostgreSQL 17.12 上验证了上述回环服务；同时用独立双连接验证批注上限和并发幂等。仍不等于真实供应商、生产部署、运行时 Drizzle 切换或跨主机验收。


### GitHub 模拟议题入口

默认 SQLite 或可选 PostgreSQL 演练配置模拟渠道密钥后，`/v1/mock/channels/github` 只验收固定合成安装、私有仓库、操作者及议题，且只接受新建评论中的单行 `/rundo`。除本机令牌外，要用专用夹具密钥按 [GitHub 签名契约](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)生成原始请求签名。正文中的评论身份是主要去重键；投递头从来不能单独授权或产生新任务。任务需人工审批，原议题只有本机元数据回执；无 HTTP 外发、GitHub 应用注册或真实评论写入。同一原议题的新建签名评论可明确使用单行 `/rundo-stop <任务 UUID>` 停止原合成任务；排队任务可撤回审批，运行中只记录停止意图。两种存储都把任务变更与投递关联写入同一个事务；不意味着可用于真实 GitHub。

### Qoder ACP 离线握手

`scripts/qoder-offline-initialize-proof.ts --isolated-runner --preflight` 先核对独立网络、进程和文件系统；未通过则不会启动 Qoder。用 `--archive /absolute/qodercli-1.1.107.tgz` 才会检查固定包的 SHA-512，并只解出已核对的两个入口文件，不安装依赖或运行安装脚本。独立的空工作目录、用户配置和临时目录不会读到项目、真实认证或宿主私有目录；根据 [Qoder 设置文档](https://docs.qoder.com/cli/installation#auto-upgrade-settings)关闭自动更新。默认只尝试 ACP v1 的 `initialize`；加 `--v2` 发送与运行端相同的 ACP v2 初始化请求。两种模式都不创建会话或调用模型。

本次云端隔离预检和固定包完整性通过。固定包的 v1、v2 两次分类诊断均确认等待期间没有标准输出（`no-stdout-before-deadline`），因此没有收到可核对的 ACP 初始化回执；**实机 Qoder 未验收**。诊断只记录固定类别，不记录供应商输出或路径。[官方 ACP 说明](https://docs.qoder.com/cli/acp)说明客户端沿用 CLI 登录态，但未保证无凭据、离线启动可回握；不能把这次静默直接归因于登录或协议版本。现有合成测试也不能验证真实账号可用模型。


### PostgreSQL 只读观察

唯一的正常预览实例先初始化临时 PostgreSQL schema 并持有写入排他锁。使用相同的 `RUNDO_POSTGRES_URL` 和 `RUNDO_POSTGRES_SCHEMA`、单独端口及不同的 64 位十六进制 `RUNDO_POSTGRES_OBSERVER_TOKEN`，运行：

```sh
RUNDO_STORAGE_BACKEND=postgres PORT=8790 node scripts/postgres-observer.ts --local-read-only
```

浏览器访问回环 `/observer`，输入观察令牌和任务 ID。该进程使用默认事务只读的数据库连接，要求 schema 已存在；只查询当前本机预览所有者所选任务的状态、审批状态及有限事件元数据，不加载请求正文、凭据、产物或 Worker。拒绝写入、迁移、投递和执行，也不会把 PostgreSQL 失效回退成 SQLite。测试覆盖正常 writer 与独立 observer 并行以及第二 writer 被拒绝；这不是多写入实例、跨主机部署或故障转移。

在**一次性 PostgreSQL 17 回环合成集群**中，可运行 `node scripts/postgres-preview-proof.ts --isolated-synthetic --abrupt-writer`。脚本只突然终止自己创建并核对的合成写入进程。独立观察服务保持在线，原锁释放之后才显式启动后继写入进程；验收核对原模拟执行标识、历史顺序和唯一原议题终态回执。不代表自动故障转移或真实 Agent 恢复。


### PostgreSQL 合成转向队列

`scripts/postgres-concurrency-proof.ts` 在临时测试 schema 显式加载独立合成转向表，不随正常预览迁移。它核对双连接并发、为人类保留一席、待发送的人类指令优先、确认超时转人工复核而不重发，以及取消时去除原文。默认不迁移、不启用转向。设置 `RUNDO_MOCK_PG_STEERING=1` 可在 PostgreSQL 预览通过 Web 提交并读取运行中 Mock 指令状态，回执只绑定原执行并记录不可逆摘要，不执行文本。未确认的转向可在原任务 Web 页面放弃。凭据绑定操作者、任务、原执行及指令，同一请求可安全重试。放弃不代表确认，之后可发送新指令；另设独立 `RUNDO_MOCK_PG_COMPLETION_SECRET`（64 位小写十六进制，不与预览令牌、渠道密钥相同），可验证签名 Mock 完成申请。人工指令待发送、发送中或待复核时只暂缓新申请，不消耗序号，也不写终态回执。放弃复核后可重试；重复申请只返回原结果。该接口不接受通用 Agent 回调，不拦截实已观察到的终态。可用 `scripts/postgres-preview-proof.ts --isolated-synthetic --mock-steering` 复验。


### Web 子任务合成日志

SQLite 与可选 PostgreSQL 仅对已挂接原 Mock 执行的内部子任务提供合成日志。接口从当前所有者的子任务记录读取有限序号，输出固定事件代码；不读真实终端、提示词、命令、路径、密钥或后台推理。首次显式读取后可续读，跟随原任务状态流时同步刷新；切换任务、令牌或锁屏立即清空。合成日志与普通状态时间线独立。真实输出需要另行验收可信来源、按原执行授权、保留与删除策略，不能复用此接口上传真实内容。


### Web 任务来源追溯

「任务来源与结果」仅读取本人当前 Mock 任务在 SQLite 或 PostgreSQL 已落账的类别、审批状态、原执行是否挂接和是否记录终态。没有审批记录不等于已获批准；原执行未确认时不推断结果。页面不接收来源原文、私有标识、审批凭据、模型输出或决策理由。重新读取状态、切换任务、令牌变更或锁屏会清屏，迟到的追溯回复不会覆盖新选择。真实 Agent 的来源关联、持久化与可见性策略另行验收。


### 可选 PostgreSQL Mock 巡检快照

`RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS=1` 只为 PostgreSQL Mock 预览启用只读快照。它不启用 `schedules` 能力，不迁移 SQLite 巡检任务，没有导入、创建、停止、审批或执行接口。只有当前任务所有者的合成快照可读；按记录时间倒序、同一时间按 ID 排序，最多 16 条，未到记录时间的快照不显示。过期只影响显示，不更新记录或触发任务。

`scripts/postgres-preview-proof.ts --isolated-synthetic --schedule-snapshots` 在隔离的 PostgreSQL 17 中用 SQL 装载合成快照并核对只读权限、过期及重启后的原记录。若已准备构建版 Web 资产、受信任的 Chromium 和固定 Playwright 1.62.0，另传 `RUNDO_PG_PROOF_BROWSER` 与 `RUNDO_PG_PROOF_PLAYWRIGHT_ROOT` 的规范绝对路径，可验证真实沙箱浏览器只发 GET、隐藏写操作和锁屏清空。没有真实定时执行或外部发送。

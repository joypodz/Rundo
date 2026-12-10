# Rundo V2.2 实施与验收

V2.2 是当前实施基线；[V2.1 验收矩阵](v21-validation.md) 仍记录已经验收的边界，不把模拟验收标成真实供应商联调。

| 路线 | 已落地 | 尚需完成 |
| --- | --- | --- |
| 1：去 Mock 与 Open Core | `@rundo/sdk` 版本化契约、Driver / Channel / SandboxProvider / AuthProvider 注册表；显式可信目录加载、独立离线 SDK 和生产扩展清单；SQLite 与 PostgreSQL 可选固定版本的托管 Driver | 其余注册类型尚未接线；继续收敛显式 preview 路径；原生 IPC、设备跨网络中继和真实 Agent 验收独立于合成测试 |
| 2：Web 工作台与逐步设置 | 沿用既有审批工作台；四个渐进设置分区可核对当前接入，修改默认模式、视图和费用阈值，并签发和撤销设备租约 | Agent 与 IM 的可编辑配置，以及浏览器接管 |
| 3：开放接入和执行 | SQLite 默认 / PostgreSQL 可选，支持 IM 原线程状态卡片与审批通知、Web 根任务可选工作区记忆，A2A 预留清单类型 | 真实 IM 账号联调、跨渠道记忆注入；A2A 本轮只验收预留契约 |

本轮不实施或验收 Docker/E2B 生产调度。Rundo 的默认执行路径仍是本地 ACP；保留通用 `SandboxProvider` 契约与现有未接线的实现。部署者可以自行决定是否用容器运行 Rundo。

## IM 状态回执卡片

在某个渠道的私有配置中设置 `statusCardUrl`（如 `https://rundo.example.org/`）并配置该渠道的 `statusToken`，即可将所有者手动发送的终态回执呈现为 Slack Block Kit、飞书卡片或 Telegram 带按钮消息。未配置 URL 时仍发送纯文本。链接只打开统一 Web 工作台，不携带任务参数、令牌或审批权；工作台仍要求原有认证。发送仍限制在签名入站绑定的原会话，不包含指令、输出或工作区信息，也不会在回执未确认时自动重发。待审批时也可手动发送 [审批通知](im-approval-notices.md)。默认不在 IM 内批准任务；可在私有配置明确启用，三种渠道实账号另行联调。

## 设备中继验收

启用本地运行端设备隧道后，所有者可在 Web 工作台设置的「端云设备与 IM」查看、签发和撤销短期设备租约。密钥仅在签发后显示，关闭设置、收起分区或清除显示后不会在页面中保留；设备连接后仍需预先配置远端与本机关联的任务，不会把所有者权限交给设备。

`node scripts/device-sse-post-tls-proof.ts` 在云端回环启动独立的控制端与本机工作端，用一次性证书运行实际 SSE/POST 中继。它证明工作端只作用于明确绑定的本机任务、不会把所有者凭证交给中继远端，并可正确回执和撤销租约。另有生产路由冒烟测试模拟服务端已收但 POST 回执丢失，验证只重试同一事件批次、不重复执行本机操作。两项均使用合成凭据；不等同于跨网络、Windows Named Pipe 或真实 Agent 验收。

## 管理员检查扩展

```sh
RUNDO_PLUGINS_DIR=/absolute/physical/directory \
  node apps/server/src/production-plugin-cli.ts --inspect-trusted
```

- 默认不读取目录。生产 SQLite 和 PostgreSQL 启动命令在显式配置相同环境变量后，会注册扩展并在所有者设置中显示名称；默认不会替换运行驱动或认证。管理员检查与普通登记的启动检查会把目录中的 `.mjs` 声明和注册放进最多 5 秒的短生命周期子进程，主进程只接收名称和类别。子进程不继承服务端环境，也不调用已登记的能力。它与主进程使用同一系统用户，只适用于可信扩展，不是文件或网络沙盒、签名验证或远程安装。Unix 下目录与入口必须归执行用户所有，不接受符号链接、组/全员可写入口或可被其他账号替换的父目录。不要把上传目录或工作区设为插件目录；模块的传递依赖也必须由管理员审核。
- `example.mjs` 默认导出 `{ id: 'example', apiVersion: 1, setup(context) { … } }`。注册项采用 `插件名:能力名`，不会覆盖内置名称。检查输出仅含已注册名称与类别，不会自动执行能力、改变身份验证或放行任务。
- 内网包可由运营方在自有薄包装项目中配置 npm 作用域路由并固定可信版本。内核不写入 `.npmrc`、不读取注册表密钥、不代装或发布 npm 包。工作区 SDK 仍为私有包；本仓库不自动向 npm 发行。

### 在 Linux 上单次预检可信 ChannelProvider

审核过某个自包含的 `.mjs` 后，可用**预先固定的完整 SHA-256** 和注册名验证它能否接收一条合成请求。不要从未经审核的当前文件自动计算并信任哈希。示例中 `ENTRY_SHA256` 是部署者已审核的 64 位小写十六进制摘要：

```sh
printf '%s\n' '{"v":1,"provider":"example:inbound","channel":"slack","sample":1}' | \
  RUNDO_PLUGINS_DIR=/absolute/physical/plugins \
  node apps/server/src/production-plugin-cli.ts --verify-channel example:inbound "$ENTRY_SHA256"
```

- 输入是最多 512 字节的固定夹具描述，不接受自定义 URL、请求头、自由正文、真实签名或凭据。注册名必须与参数一致；`channel` 选择 `github`、`feishu`、`slack` 或 `telegram`，`sample` 为 1–9999 的整数。
- 预检在本机用内存构造 `POST https://rundo.invalid/channel-preflight`（仅 `Content-Type: application/json`）。请求 JSON 含 `provider`、`principal` 和 `event`。例如样本 1 的 tenant/actor/installation/thread/messageId 分别为 `synthetic-1-tenant`、`synthetic-1-actor`、`synthetic-1-installation`、`synthetic-1-thread`、`synthetic-1-message`；正文固定为 `Rundo synthetic channel preflight`。所选 provider 的 `receive` 最多调用一次。输出只有 `pass`（退出 0）、`mismatch`（返回的身份或事件与预期不符）或 `refused`（未接受或不能安全验证）；后二者非零退出，不打印插件日志。
- 仅装入所选入口的已验证字节，不挂载插件目录，不解析本地相对依赖。需要支持用户/网络/PID 命名空间的 Linux、系统 `/usr/bin/unshare`、`/usr/bin/bwrap`、标准系统库及本项目的 Node。这是已运行 `pnpm install --frozen-lockfile` 的源码检出中的管理员命令，不是独立 CLI 归档内的入口。隔离根不挂载工作区、插件目录、HOME 或 /run，也不转交父进程的环境变量；Node 文件读取仅开放两个可信模块。隔离不可用、插件挂起或提前退出都拒绝，无非隔离回退。
- 这是给**已有信任**的扩展检查输入输出契约，不是运行不可信插件的通用沙盒。要求供应商专有格式或真实签名的实现可以合法地拒绝此夹具。成功不代表签名验证、真实渠道接入、身份认证或任务派发已经接通；它不调用 AuthProvider，不向 IM 发消息，不写生产数据。

### 独立内网扩展开发

安装锁定依赖后，运行 `node scripts/stage-private-sdk.ts /absolute/output/directory` 可生成 `@rundo/sdk` 根入口的私有 ESM 与类型声明归档。它把 Rundo 的契约编入声明，不要求消费者安装其他 Rundo 工作区包；只声明锁定版本的公开 Zod 类型依赖。用于开发扩展的入口是 `@rundo/sdk`，不是运行端内部的 `@rundo/sdk/node`。

用 `node scripts/private-sdk-consumer-proof.ts` 或干净树验收的 `--private-sdk` 验证：在独立目录仅从本地归档离线安装，以 TypeScript 严格编译扩展，经过钉住入口哈希的加载后仍须通过 Web 审批才执行。该验证也确认不兼容版本无法调用注册入口。它不发布包，不接触实际注册表，也不能证明扩展具备操作系统沙盒。

## 运行一个指定版本的托管 Driver

维护者可以用 SQLite 的独立启动入口，不影响默认 ACP：

```sh
RUNDO_PLUGINS_DIR=/absolute/physical/plugins \
  node apps/server/src/production-local-cli.ts --plugin-config /absolute/private/config.json
```

私有配置字段为 `directory`（已初始化所有者令牌的目录）、`tenant`、`owner`、`port`、`driver`（如 `example:runner`）、`entrySha256`（所选插件入口的 SHA-256）和 `deploymentRevision`。选择的 Driver 必须声明 `execution: 'hosted'`。固定哈希的部署只主动导入所选入口，不扫描或执行同目录的其他独立插件；入口哈希不匹配时不会执行该模块。所选入口声明的依赖仍照常加载，哈希不覆盖这些依赖。托管入口在一个独立子进程中加载、注册并调用 Driver。子进程不继承 Server 的环境变量，服务令牌和账本不会经接口传给它；如需插件专用凭据，应独立部署，不要依赖读取 Server 的环境。独立进程隔离故障，不限制同一操作系统用户本可访问的文件或网络，因此入口和依赖仍必须由管理员信任并保证运行期间不改写。更新传递依赖或部署配置时请更改部署修订号，旧任务不会交给新版本，也不会自动迁移。

Web 提交仍须由所有者审批，后台写入执行声明后才发送获批内容。待审批、未归属和旧版本任务不发给插件；启动回执不明时不重新提交。终态回执在任务详情以纯文本展示。子进程断开后，已获批但尚未开始的任务保持排队，不会把响应丢失的任务当成没开始而重发。此入口未接 IM、工作区授权或真实第三方服务。普通扩展清单使用单独的短生命周期检查进程，不复用持久的托管 Driver 子进程。

PostgreSQL 入口同样支持 `--plugin-config`，把上述私有托管驱动配置放在 `local` 字段，并保留通常的 `postgres` 连接配置。托管任务不会使用本机目录授权。自动化验收使用 PGlite；没有用真实 PostgreSQL 服务或实际供应商账号联调。

### SQLite 与 PostgreSQL 工作区记忆

本地 ACP 的私有配置中显式设置 `"memories": true` 后，所有者可在 Web 的「主会话编排」手动维护最多四条规则。规则不从聊天或 Agent 输出自动提取，只作用于该身份和已登记工作区的新 Web 根任务。记录选择与任务审批内容在同一事务内冻结；规则删除后，既有任务和同一提交键的回执保持不变。规则不是工具权限，不会使任务跳过审批。默认、IM、子任务或托管插件入口不开启此功能。PostgreSQL 使用私有配置的 `local.memories` 开关，自动化验收使用 PGlite。

## Web 运行控制

在工作台设置里，所有者可暂停新的 ACP 任务启动，也可暂停已登记的 Slack、飞书或 Telegram 接单。默认都不暂停，设置按所有者持久保存，并通过修订号处理并发网页修改。暂停不取消运行中的任务，不撤销既有审批，也不修改 Agent 可执行文件、工作区或 IM 身份密钥。暂停期间收到的 IM 请求不会排队。恢复后，已批准等待启动的任务可继续运行。

Slack、飞书和 Telegram 可选择启用[原线程内审批](im-approval-notices.md)；开启须由部署者在私有配置中指定，不能在网页上隐式扩大权限。

### Windows 同机 IPC

Windows Named Pipe 目前默认禁用，仅可用 `RUNDO_EXPERIMENTAL_WINDOWS_IPC=1` 显式启用本机验收。启用后，Windows CLI 的 `rundo daemon init`、`rundo up --local` 和 `rundo daemon status` 使用 Windows PowerShell 5.1 提供的原生命名管道，默认目录为 `%USERPROFILE%\.rundo-ipc`。可用 `RUNDO_DAEMON_DIR` 选择本机物理盘上的专用目录；首次初始化创建当前用户独占目录，现有目录必须已满足权限限制。令牌使用当前用户的 DPAPI 加密，不与 Unix 的明文令牌文件互换。管道按用户 SID 和目录隔离，仅允许当前用户并拒绝网络登录；客户端检查管道句柄上的访问规则，再提交令牌和请求。已有 Unix socket 权限检查保持不变。

`node scripts/windows-ipc-proof.ts` 必须在 Windows 原生环境运行。它覆盖创建、重复启动拒绝、认证、提交流转与清理。Linux 只跑协议与边界仿真，不算 Windows 验收。Windows 上的生产本地 Agent 工作区登记、设备隧道及 VS Code 的原生管道入口还未接通；设置运行端端口或尝试通过 Windows CLI 协议提交、查询、停止任务会明确被拒绝；底层协议的任务测试使用注入的回调，不等于生产执行。

### VS Code 只读任务状态

macOS/Linux 以同一用户运行本机 Server 与 Daemon；给 Daemon 配置同机 Server 的 `RUNDO_PORT`，令牌目录保持一致。VS Code 中运行 **Rundo: Check Local Task Status** 并输入任务 UUID。扩展使用进程的 `RUNDO_HOME`（兼容 `RUNDO_DAEMON_DIR`）或默认的 `~/.rundo`；不读取工作区配置、选择的代码或对话内容。只显示任务状态及是否已请求停止，不执行任务或替用户审批。单元测试连接合成套接字，原生测试需能绑定 Unix socket。

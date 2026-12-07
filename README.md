# Rundo · 本地原型

Rundo 保留任务所有权，交给后台执行器完成。入口拿到已落库的任务 ID 就返回，不等待执行。Node.js 24+（原生运行 TypeScript 和 SQLite），无需安装 npm 依赖。真实执行在 macOS 或 Linux 上需要 Git 和 Codex CLI。

## 跑一遍

在项目目录执行：

```sh
npm test
npm run rundo -- submit "为项目补一段运行说明"
npm run rundo -- worker --once
npm run rundo -- status <输出的任务ID>
npm run rundo -- inbox
```

默认是安全的模拟执行，不调用模型，也不改代码。将 Worker 命令去掉 `--once` 可持续处理任务，同时在另一个终端提交或查状态。两个进程要使用同一个数据目录。用 `cancel <ID>` 请求取消。用同一 `RUNDO_EVENT_ID` 重放以检查去重。inbox 是可重复读取的本地交付日志，不是外部推送；每条通知有稳定 ID。

## 使用真实 Codex

准备一个已登录且支持 `exec --json` 的 Codex CLI，以及一个**已有提交的本地 Git 仓库**。只让可信的操作员启动 Worker，绑定一个专用账号、受控环境和明确授权的仓库，不要把这个原型直接暴露给公共 IM 或不可信仓库。数据目录不能与被处理的 Git 仓库互相包含。

```sh
export RUNDO_REPO=/absolute/path/to/your/local/repo
export RUNDO_DATA_DIR=/absolute/path/to/private/rundo-state
export RUNDO_EXECUTOR=codex
npm run rundo -- submit "补充 README 的开发步骤"
npm run rundo -- worker
```

Codex 为每个任务克隆源仓库已提交的 HEAD，未提交的本地改动不复制；执行副本移除远程源，使用 workspace-write 并禁用工具命令的网络权限。默认不提交、不推送。成功时在 status 返回的 artifact 路径保存 Git 补丁。Agent 自述的测试不会被标作独立验证。执行器进程仍需访问提供商，且 workspace-write 不是多租户安全边界。Codex 集成消耗配置账号的额度或产生 API 费用。不要在命令行任务文字里放密钥。

## 目录结构与开发检查

见 [目录结构与开发约定](docs/architecture.md)。提交前运行 `npm run check`，一次执行自动测试和三套协议替身验收。

## 边界和下一步

- `src/core/contracts.ts` 定义 Channel 和 Executor 接口；`main.ts` 启动时注册执行器，不动态加载第三方插件。
- `src/storage/sqlite-store.ts` 事务化接单和终态通知；`src/core/worker.ts` 负责租约、取消与超时。租约到期进入 needs_review，保留工作目录和已知会话 ID，不自动重放。取消不回滚已发生的文件更改。
- 当前是单用户本地原型，提供仅监听回环地址的 Web 验收台和 Qoder ACP 适配器；未接真实 IM、真实工具交互审批、恢复已有 Codex 会话、独立测试复跑或 GitHub 发布。终态通知没有第三方投递回执。
- 下一步使用专用测试仓验证真实 Codex 和 Qoder，并选择一个 IM。接入真实 IM 前需完成事件验签、身份和仓库授权、投递重试与去重、执行环境隔离。

### 云端验收记录

在托管云电脑上，自动化测试使用 Codex 协议替身修改一个受跟踪文件并新增一个文件，在干净副本执行 `git apply --check` 和 `git apply` 后核对两项内容。真实 Codex 使用该云环境已有登录时，在建立线程前报只读文件系统错误；改用新的可写状态目录进行探测时，沙箱仍拒绝启动所需的 App Server 套接字。不要关闭沙箱或复制凭据来规避限制。下一次需要在支持 Codex CLI 沙箱并已授权的云执行环境复跑同一测试。

## 云端浏览器验收台

`npm run dev` 同时启动 Node 网页和独立的模拟 Worker，使用固定的私有 SQLite 验收目录，服务重启时保留已有任务和通知，且不会继承真实仓库配置。由云端预览平台提供私有浏览器访问；Node 默认只绑定回环地址，本项目不包含生产认证，不要开放给公网。开发服务支持标准 `--port` 参数。提交两条任务，观察第二条排队和第一条运行；刷新网页后查看是否仍在，或取消排队任务。这里用的是真实任务存储和 Worker，但不是 Codex 模型执行。

## 可重复的云端 Codex 验收

- `npm run accept:cloud -- --fixture`：协议替身，用于验证验收程序本身。
- `npm run accept:cloud -- --real`：在受支持且已登录的云端 Codex CLI 环境执行。可能使用账号的额度。仅 `real-codex-passed` 表示真实验收通过。

两种模式都创建一次性 Git 仓库和 SQLite 数据库。第一项任务运行时接收第二项；对交付补丁执行 `git apply --check` 并应用到干净副本，逐字检查 README 和新文件、确认源仓库没变，再处理第二项和两条通知。结束后清理临时测试数据，不写入业务仓库、不推送。因权限、登录或套接字问题无法建立会话时，报告失败；不能用替身结果替代真实验收。

## 本地 Codex App Server（stdio）

首版只接运行在 Worker 所在机器上的 Codex / Qoder。云服务器只用于验收同一种本地进程集成，不调用托管 Codex Cloud，也不启动公网 App Server。使用已登录的本地 Codex CLI；已安装版本必须支持 `codex app-server --listen stdio://`。

- 选择 App Server：设置 `RUNDO_EXECUTOR=codex-app-server`，其余环境设置（仓库路径、状态目录）同 CLI。
- 保留批处理：`RUNDO_EXECUTOR=codex` 仍走 `codex exec`。
- 云端验收：`npm run accept:cloud -- --fixture --app-server` 检查协议替身；在兼容并受授权的云测试机上，通过 `npm run accept:cloud -- --real --app-server` 验证实际模型执行。
- 目前支持握手、独立线程建任务、消费文本事件、任务中断和补丁交付。没有恢复旧线程、网页流式展示或人工审批回传；交互审批默认不授权。采用工作区写入沙箱，不开放命令网络。

## 本地 Qoder ACP

首版通过 `qoder --acp` 启动 Worker 所在机器的 Qoder 进程，使用 ACP v1 JSON-RPC。它与 Codex 共用任务隔离目录、状态与补丁交付。适配器未向 Qoder 暴露客户端文件系统或终端能力，默认不批准交互权限，并额外禁用 Bash 和网页搜索/抓取工具。这些限制不是操作系统沙箱。

- 操作员先配置受控的 OS 隔离和本地 Qoder 登录，再设置 `RUNDO_QODER_ISOLATED=1` 和 `RUNDO_EXECUTOR=qoder`。这项标记只声明环境已隔离，不会创建隔离。可选 `RUNDO_QODER_BIN` 指定受信任的本地可执行文件。
- 云端协议替身：`npm run accept:cloud -- --fixture --qoder`。真实验收：兼容且已登录的隔离云测试机运行 `RUNDO_QODER_ISOLATED=1 npm run accept:cloud -- --real --qoder`。仅 `real-qoder-passed` 算真实通过；不接受替身代替。
- 云端浏览器验收台仍固定使用模拟 Worker，不暴露真实 Agent。当前未接飞书等外部 IM，也不推送或发布代码。

### 开发顺序

核心任务规则先写一个会失败的测试，再实现并跑全套回归。用存储和 Worker 测试覆盖状态转换；用 HTTP 测试覆盖真实入口、去重和会话边界；用协议替身覆盖各 Agent 适配器。只有具备真实本地 Agent 的云端验收通过才算完成真实接入，不能替换为模拟结果。

### Web Channel 全链路验收

网页入口不直接执行模型。Web Channel 把已隔离的浏览器会话和事件 ID 转成接单请求，后台 Worker 执行后把通知写入 SQLite；网页读取同一会话的通知。可选择正常交付、慢任务、执行失败、执行超时。超时由 Worker 的真实截止时间触发，失败不生成交付物。浏览器只允许模拟场景（含下文的等待审批），不允许指定 Codex 或 Qoder。通过此流程证明的是 Rundo 的 Web Channel 与任务闭环。

- 浏览器刷新或 Node 与 Worker 进程重启后，同一浏览器会话仍可查到任务和通知，重复提交不会再次执行。未确认结果的运行中任务在租约过期后标为待核对，不自动重跑。整个云工作区被重新创建或会话 Cookie 失效不在此保证内。

### Web 验收台重试

明确失败的模拟任务可以点「用正常模拟重试」。原失败记录和通知保留，新任务有独立 ID 并显示来源；多次点击或重发只复用同一个重试任务。对已结束的非失败任务、状态待核对的任务及不属于当前网页会话的任务，不开放重试。重试路径依然只调用模拟执行器。

### MVP 功能基线

[DeepSeek SuperAgent 功能对照](docs/deepseek-parity.md) 记录已通过、仍是替身和未完成的能力。

网页验收台新增「等待审批」和「查看轨迹」。模拟任务在原网页会话明确批准前不进 Worker 队列，拒绝不会执行。审批窗口为接单后 15 分钟；过期任务自动取消，只回一条终态通知，迟到批准一律无效。状态转换与 SQLite 同事务记录；旧任务迁移只给出迁移时状态，不伪造早期轨迹。此能力仅验证任务信任边界，不会批准真实 Codex 或 Qoder 的工具调用。


### Web 任务跟进

在任务列表点「任务跟进」，只对选定的排队或运行中模拟任务补充说明。跟进不新建、不重启任务，也不会流向同一网页会话里的其它任务。重发同一消息 ID 不会重复保存；状态和正文可在服务重启后查询。任务成功交付时只确认模拟执行器实际读取过的跟进；任务结束前没被确认的跟进标作「未确认处理」，不会悄悄丢失或在后来自动重投。真实 Codex / Qoder 跟进及原会话续跑尚未接入。


### 外部原线程回执（仅协议替身）

外部接单和回执使用不同的稳定 ID。只有经过适配器验真、且属于允许账号、来源和发送者的事件可走外部接口。完成回执与任务终态一起落库，投递前重新检查目的地授权；回执只有任务 ID 和状态，不包含任务正文、执行结果或本地路径。暂时失败按退避策略重试，收到明确的永久失败则停止，到达重试上限则待核对。回复必须由供应商或适配器保证同一 ID 不会重复发布；不能用不可靠的查询加写入直接代替这项保证。

云端替身验证服务已收件但响应丢失的情况：重启后仍复用出站 ID，原线程可见回执只有一条。GitHub 接入时先限定 Issue/PR 会话评论，行内评审另算。当前没有注册 GitHub/飞书真实适配器，不会对外发送。

# Rundo V2.1 阶段 1

生产入口和测试入口将分离。云端只用合成数据、MSW 拦截和仿真 stdio，不启动真实 Agent、不登录；真实设备和渠道由仓库所有者本地验收。SQLite 保持默认，PostgreSQL 可选，Redis 不是启动依赖。

- HTTP 与 Codex 测试驱动、合成账户探针及关联 SSE 解析替身迁入 `tests/helpers`，不再由生产 Agent 驱动包导出。
- Vitest 单元和 Smoke 测试加入现有命令。迁移期间继续运行原有 Node 单测与回环 Smoke，不能用少数新用例替换原有覆盖。
- VS Code 已归入 `apps/vscode-extension`，保持原扩展 ID；未发布。

现有 Server、CLI 和 Web 演练入口仍含部分 Mock。完整生产构建、旧替身彻底迁移、共享核心扩展、真实 ACP SDK 驱动、独立 Daemon 及其隧道均未验收，不能标为完成。

Node 驱动目录已引入 ACP SDK 的显式 v2 入口，合成 stdio Smoke 验证握手、拒绝降级、拒绝进入未完成的权限交换和中止。该入口只初始化，不检查登录态，不创建会话，也未启用实际 Agent。

内存执行替身、合成 ACP 驱动和合成模型面板只由测试组合加载。默认 Server 应用不会注册该模型面板或返回它的标志；原 Web 模型面板测试与回环行为保留。其他内置演练入口仍需继续拆出。

Node 子入口可在调用方确认授权后建立一次新的 ACP 会话。它只显示归属该会话的文本，在同一插入消息得到回显并观察到前台运行后才接受空闲通知；返回前台停止原因，不把它冒充任务最终结果。工作区保险丝检查规范物理路径、属主上下文、撤销与绑定变化，但不是 OS 沙盒，不替本地工具授权。测试仍使用固定仿真进程；完整的权限审批、持续补充和 Server 调度接线尚未完成。

CLI 的 `agent catalog` 列出内置 ACP 适配器；`agent plan <name>` 仅探测固定可执行文件名并显示明确的安装计划。`agent add --builtin <name>` 只在检测到适配器后登记本地清单；未安装时只显示计划，未检查登录态，也不会运行安装命令。配方参考 [Qoder CLI 安装](https://docs.qoder.com/cli/installation)、[Codex ACP](https://github.com/agentclientprotocol/codex-acp)、[Claude Agent ACP](https://github.com/agentclientprotocol/claude-agent-acp)。列入目录不代表已验证厂商支持 ACP v2。

`agent install <name> <npm|pnpm|brew>` 只接收内置配方。它在交互终端显示管理器的规范路径和逐项参数，必须输入 `INSTALL` 才能在本机执行。确认后若管理器变化，则不安装。安装结束与成功检测适配器分开报告，不检查登录态。自动验收只注入替身，不运行实际安装。

本地演练的启动组合已移入 `tests/helpers/server/preview-entry.ts`。仓库开发命令与旧 Smoke 仍可启动原演练；这条路径不是生产发行入口。Server 仍有其他演练模块待迁移。

同线程合并时间窗与子任务租约上限抽到无运行时依赖的 core；SQLite 使用共享计算，可选 PostgreSQL 使用同一租约参数。原事务、权限和回执规则未移出持久层。Vitest 假时钟验证合并上限与父租约边界。

SQLite 持久执行替身、PostgreSQL 演练组合、模拟完成请求都归到测试目录，真实 PostgreSQL 连接池留在 Server。现有回归保留；这不代表其他演练路由已全部移除。

本机 Unix 套接字新增鉴权探活适配器，只接受带令牌的探活消息，不收任务命令或路径。云端当前权限拒绝绑定文件路径的 Unix 套接字，因此这里只运行输入边界单测。受信本机可用 `RUNDO_VERIFY_UNIX_SOCKET=1 pnpm exec vitest run --project smoke tests/smoke/unix-daemon-ipc.test.ts` 单独验证实际绑定。尚未接入 Daemon 主命令，Windows Named Pipe 也未完成。

本地 ACP 执行器实现了现有 Driver 接口。它只在原提示确认插入后回执，重复请求不二次提交。前台停止本身不构成终态；只有独立账本策略确认的结果才能落成终态。失联或证据不足时不自动重试。还未把该执行器设为默认入口，持续补充仍待接线。

ACP 取消只向已观察到运行的原前台发送一次通知。通知送达不是任务取消完成；还必须收到同一会话的取消结果、确认后台为空，并得到独立终态策略确认。其他会话、连接断开或仍有后台活动都不报已取消。

同一 ACP 会话可执行一份已独立授权的补充。排队等到原前台正常结束；插话先只发一次取消，得到原前台确认且后台为空才发第二个提示。补充授权被撤销、连接不清楚或收到其他会话更新时都不重发或续跑。该接口接受预先批准的补充，尚未接入 Web 的即时输入。

Server 已有显式选择本地 ACP 的执行 Worker 组合：只受理同一操作者在账本中批准、已领取的任务；解析工作区后再检查一次审批与取消状态。未把它设为默认，不保证前台结束等于任务终态。全链路用同机内存 SQLite 和仿真 stdio 验证。

通用任务 Worker 不再知道模拟转向的数据库方法或 Driver。原演练通过测试/演练组合显式注入转向处理，旧回归不变；实际 ACP Worker 不加载该模拟处理。

新增 HTTPS SSE/POST 端云传输接口与客户端。绑定设备和租约、拒绝跳转与跨作用域消息、检查游标和批次回执；断开后不会盲目重发未确认的写入。测试用本地注入的请求联通两端，未访问公网。入口尚未绑定实际配对注册表和 Daemon 调度，不等同于生产端云隧道已开通。

生产 CLI 有独立的单文件 ESM 构建入口，构建检查不允许依赖演练、测试文件或外部 npm 运行时依赖。独立目录验证了初始化、内置 Agent 列表、安装计划和非交互拒绝，未发布任何 npm 包。生产入口的 `up --local` 当前只启动认证探活 Daemon，不会启动 Agent 或完整 Server；实际 Unix 绑定、Windows Pipe、任务与隧道接线仍待完成。仓库原有演练和 Smoke 入口保持不变。

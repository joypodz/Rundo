# Rundo 系统架构总纲与生产级重构执行手册（Master Spec）

> 当前仓库的开发和验收入口以[开发说明](../README.md)为准。以下历史阶段中的独立冒烟脚本是覆盖要求；这部分回归现由默认集成测试运行。

## 1. 项目定位与核心架构哲学
**Rundo** 是一个用户自备环境的端云混合通用 Agent 统一控制平面（Control Plane）。它不自研大模型推理循环，而是通过标准化协议连接全渠道交互端（IM + VS Code 插件 + Web 指挥台）与统一执行节点（本地电脑 / 自备云服务器 / 容器内的 `@rundo/cli`），调度现成 Agent（Qoder CLI、Claude Code、Codex CLI 等）。

### 八大核心设计铁律
1. **用户自备环境与双模状态总线（`StateBus` + `DB`）：** 默认单机零依赖模式使用 `SQLite + MemoryStateBus`；配置 `RUNDO_REDIS_URL` 与 `RUNDO_DB_URL` 后自动切换为 `PostgreSQL + RedisStateBus` 实现端云多实例共享状态协同。在线 `Rundo Server` 检测到名下无在线节点时，`<200ms` 返回友好启动指引，严禁静默丢弃。
2. **零额外运行时依赖与双模代装：** 构建时通过 `tsup` / Docker 内联打包所有运行依赖，用户安装 `@rundo/cli` 后无需手动 `pnpm install`；外部 Agent 支持 `npx -y` 按需免装运行，交互终端下 `rundo init` / `rundo agent add` 采用“静默探测 + 透明确认代装”，无头环境支持 `--non-interactive --auto-install` 全自动静默安装。
3. **死磕 ACP 2.0 标准协议：** 统一围绕 `@agentclientprotocol/sdk`（over stdio）驱动本地与云端 CLI，不自建私有解析器、不依赖原生 C++ `node-pty`。
4. **统一会话交接原语（`handoffSession`）：** 无论是手动切换 Agent、任务突然变复杂自动升档、连续失败 2 次自动升档，还是遇 `429/402` 熔断切换备选，均复用同一交接函数——提取前序会话精简摘要（~300 Token）+ 保留原工作区与产物引用，优雅结束旧进程并拉起新 Worker 接管，同一 `threadId` 对话流不断层。
5. **跨端规范统一（零磁盘入侵）：** 全局规范仅作为内存中的首轮指令前缀透传，**不写入工作区 `AGENTS.md`，也不修改 `.git/info/exclude`**，有利于利用前缀匹配特性提升 Prompt Cache 命中率。
6. **主会话与 Worker 会话信息隔离铁律：** 主会话 `<150ms` 即时状态回执，严格隐藏原始思考过程（`isThought`）与底层工具调用入参，仅展示最终结论、审批/计划卡片、交接分割线与一行紧凑进度条；点击具体 Worker 才展示思考链与实时终端流。前端隐藏算力三档选择器，仅在后台 `spawn_worker` 中保留 `tier: 'fast' | 'balanced' | 'deep'` 原语。
7. **防串线多 IM 自动合流：** Thread 原生强绑定优先 + 正交意图门禁（过滤无关生活闲聊防污染代码上下文）+ 多任务并行轻量语义匹配（`> 0.85` 自动合并）+ 串行 `steer` 并发锁与未读人类消息门禁。
8. **生产代码零 Mock 污染 & Open Core 继承：** 删除冗余 `test/` 目录合并为 `tests/`，测试替身剥离至 `tests/helpers/`（Vitest + MSW + 仿真 stdio 脚本）；导出 `@rundo/sdk` 并支持扫描 `RUNDO_PLUGINS_DIR` 动态加载内网私有扩展。

---

## 2. Monorepo 目录结构（两级扁平领域分层）
- **禁止平铺长前缀文件：** 严禁在 `src/` 下平铺 `runtime-artifact-diff.ts` 等文件，一律按领域归入子目录（如 `runtime/artifact-diff.ts`），所有 `src/` 下最多保持 **2 级领域子目录**。
- **根目录与包结构：**
  - `tsconfig.base.json`（严格 TS 基线）、`vitest.config.ts`、`docs/rundo-master-spec.md`
  - `packages/sdk`（公共发布包 1：纯类型与扩展契约）、`packages/protocol`（Zod 环境变量与配置契约）、`packages/db`（SQLite/Postgres）、`packages/core`（`routing/`, `session/`, `security/`, `bus/`）、`packages/agent-drivers`（`/node` 子入口真实 ACP 2.0 驱动）、`packages/channels`（飞书/Slack 400ms 节流与超长转附件）
  - `apps/server`（内嵌 `apps/web` 静态资源打单 Docker 镜像）、`apps/web`（注意力优先 Workspace & Codex 风格双胶囊底栏 & 渐进披露 Settings）、`apps/cli`（公共发布包 2：`@rundo/cli` tsup 500KB 纯 ESM + `rundo config` + Git 快照回滚）、`apps/vscode-extension`（UDS 本地套接字直连）
  - `tests/`（`unit/`, `helpers/`, `smoke/`）---

## 3. 核心模块极简工程规范

### 3.1 真实 `AcpAgentDriver` 与连续补充双模式（`packages/agent-drivers/src/node`）
基于 `@agentclientprotocol/sdk` 与 `child_process.spawn`（stdio NDJSON 管道）实现：
- **内置官方推荐 Agent 清单（`rundo-agent.json`）：**
  - `qoder`（`entry: "qoder --acp"`，配方：`brew install qoder` / `npm install -g @qoder-ai/qodercli`）
  - `codex`（`entry: "npx -y @agentclientprotocol/codex-acp"`，配方：`npm install -g @openai/codex` / `brew install codex`）
  - `claude-code`（`entry: "npx -y @zed-industries/claude-code-acp"`，配方：`npm install -g @anthropic-ai/claude-code`）
- **连续补充双模式（解决 ACP Turn 并发限制）：** 维护 `isPrompting` 与 `pendingQueue`：
  - `steer`（默认，立即插话纠偏）：正在执行时先调 `await connection.cancel({ sessionId })` 优雅中止当前工具调用，确认后再携带 `"[用户中途补充要求]: " + instruction` 发起新 `prompt`，保留全部已改文件与上下文。
  - `queue`（温和顺延补充）：压入队列，等当前轮次自然结束后自动合并发送下一轮 `prompt`。
- **首轮内存规范注入与权限挂接：** 会话首次调用 `prompt` 时在内存中自动拼接用户的全局规范前缀（严禁写项目 `AGENTS.md` 或修改 `.git/info/exclude`）；拦截 `requestPermission` 及文件/终端代理回调，强制经本地 `safety-fuse.ts`（`fs.realpath` 校验位于工作区白名单内 + 拦截 `rm -rf`/`sudo` 等高危命令），通过后再推往飞书/Web 审批卡片。
- **第三方插件隔离：** 自定义 JS 插件必须通过 `child_process.fork` 作为独立子进程运行。

### 3.2 双模 `StateBus`、统一交接 `handoffSession` 与被动熔断（`packages/core`）
1. **双模状态总线（`StateBus`）：** 提供 `MemoryStateBus`（默认单机零依赖）与 `RedisStateBus`（配置 `RUNDO_REDIS_URL` 时自动启用，支撑端云多实例共享状态协同）。
2. **统一会话交接原语（`handoffSession(fromSessionId, targetConfig, nextInstruction)`）：** 统一支撑手动换 Agent、任务复杂度跃迁自动升档、子任务连续失败 2 次自动升档及 `429/402` 熔断切换备选。步骤：提取前序会话精简工作摘要（~300 Token）➔ 关闭旧 Worker 子进程 ➔ 拉起目标新 Worker 绑定原 `cwd` 与 `artifactRefs` ➔ 首轮注入全局规范前缀与交接摘要，并在主对话流推送轻量交接分割线（如 `🔄 已交接至 [Codex]，已同步前序上下文`）。
3. **防串线合流、乐观锁与被动熔断器：**
   - 飞书/Slack 回复（Reply/Thread）强绑定原会话；主对话框新消息先经正交意图门禁过滤无关生活闲聊，避免污染工程 Worker；多任务并行时按一句话摘要置信度匹配（`> 0.85` 串行 `steer` 合并）；结算前检查未读人类消息门禁。
   - 所有审批状态更新携带 `version` 乐观锁（`WHERE id = ? AND status = 'pending' AND version = ?`）。
   - 50 行被动熔断器：捕获 `429` 或超时标记 `COOLDOWN`（冷却 60 秒并通过 `handoffSession` 切备选，到点懒恢复）；捕获 `401/402` 标记 `OFFLINE` 硬摘除并推送续期提醒卡片。

### 3.3 无头配置 CLI、双模代装与 Git 一键回滚（`apps/cli`）
- **无头配置优先级与命令集：** `默认基线 < $RUNDO_HOME/config.json < 环境变量（RUNDO_SERVER_URL, RUNDO_NODE_TOKEN, RUNDO_ALLOWED_WORKSPACES） < CLI 参数`。实现 `rundo config set <key> <val>`（带 Zod 实时校验）、`get <key>`（默认掩码脱敏）、`list`（标注来源）、`import <file-or-json>`、`reset`。检测到 `!process.stdout.isTTY` 或 `--non-interactive` 时严禁卡在交互提示符上。
- **双模外部 Agent 代装（`rundo init` / `rundo agent add`）：** 探测 `PATH` 与登录态，嗅探 `brew`/`npm`/`pnpm`；有头终端展示真实安装命令供勾选确认，无头场景支持 `--non-interactive --auto-install` 全自动静默安装。
- **Git 悬空快照回滚与 UDS：** 本地 Git 仓库启动代码任务前执行 `git stash create` 绑定快照 Hash，用户点击 `[↩️ 一键回滚本次修改]` 或发 `/rollback` 时执行 `git reset --hard <snapshotHash>`；监听 `~/.rundo/daemon.sock`（Windows Named Pipe）。

### 3.4 注意力优先 Web Workspace & 渐进披露 Settings（`apps/web` & `apps/vscode-extension`）
- **视图隔离：** 生产路由收敛为 `/` 与 `/chat`，清除 `/web`、`/console` 旧演练路由；顶部 32px 脉搏条；左侧置顶 **`🔴 等待人工介入`** 收件箱；中间主对话流严格隐藏思考过程与工具入参，仅展示结论、计划/审批卡片、交接分割线、回滚/规则沉淀按钮及单行进度条（点击打开具体 Worker 才展示思考链与实时终端流）；右侧 Live Canvas 支持局部 Diff 勾选；后端未连接时展示离线引导页。
- **聊天输入框底栏双胶囊交互（1:1 复刻 OpenAI Codex 底栏浮层手感）：**
  - **左侧权限胶囊（`[🛡️ 请求权限 ▾]`）：** 复刻 Codex 三档权限菜单（`请求权限` / `帮我请求` / `完全访问权限`，琥珀色警示态），**权限严格遵循“父传子透传、只降不升”**，随 `TASK_DISPATCH` 向下透传给所有派生 Worker。
  - **右侧执行体与推理浮层（`[Codex · gpt-5.3-codex (High) ▾]`）：** 顶部 `✨ 自动智能匹配`；中间将已接入且健康的 `Agent · Model` 组合**打平为一级单列清单**；底部通过分隔线隔开横向分段选择条 **`Low` | `Medium` | `High` | `Extra High`** 切换推理程度并自动收起浮层。
- **渐进披露 Settings（4 分区 Auto-save）：** 1) Agent 接入与认证（仅渲染已接入卡片及健康状态，未接入收纳进 `+ 接入新 Agent` 弹窗）；2) 主会话、全局规范（仅作首轮内存前缀注入）与主备 Failover 链；3) 设备节点、配对码与 `[+ 添加无头/沙盒节点]` 一键导出 `rundo config import` 配置包；4) 安全级别与预算/步数熔断阈值。
---

## 4. 三阶段落地指令（直接复制发给 Codex）

### 阶段 1 指令：目录与测试边界隔离、无头配置 CLI 与真实 ACP 2.0 驱动
> “请严格按照 `docs/rundo-master-spec.md` 开始执行 **阶段 1**，保持现有 `pnpm check` 与 `pnpm smoke` 100% 通过：
> 1. **目录规范与生产零 Mock 隔离：** 建立 `tsconfig.base.json`；合并根目录 `test/` 至单一 `tests/` 目录（下设 `unit/`、`helpers/`、`smoke/`），将现有 `packages/*/src` 与 `apps/*/src` 中的 Mock 替身代码彻底剥离迁移至 `tests/helpers/`，删除旧演练路由及 `RUNDO_MOCK_*` 分支；禁止在 `src/` 下平铺长前缀文件，统一按领域拆分为最多 2 级子目录（如 `runtime/artifact-diff.ts`、`routing/`、`session/`、`security/`、`bus/`）；更新 `pnpm smoke` 改用 Vitest 依赖注入 Spy、MSW 网络拦截器与仿真 ACP stdio 子进程脚本完成回归验收。
> 2. **核心、双模总线与 Open Core 契约：** 在 `packages/protocol` 用 Zod 统一定义标准化环境变量（`RUNDO_HOME`、`RUNDO_PORT`、`RUNDO_DB_URL`、`RUNDO_REDIS_URL`、`RUNDO_PLUGINS_DIR`）与 `config.json` 契约；在 `packages/core` 实现可配置的 `StateBus`（默认 `MemoryStateBus` 零依赖单机启动，配置 `RUNDO_REDIS_URL` 时自动切换为 `RedisStateBus` 支持端云多实例共享状态协同）；导出公共类型包 `packages/sdk`（定义 `RundoPlugin`、`AgentDriver`、`StateBus`），支持扫描 `RUNDO_PLUGINS_DIR` 动态注册扩展。
> 3. **真实 ACP 2.0 驱动与无头配置 CLI：** 在 `packages/agent-drivers/src/node` 实现真实 `AcpAgentDriver`（支持 `qoder`、`codex`、`claude-code`、`steer` 先取消重发与 `queue` 连续补充双模式、仅作首轮指令内存前缀的全局规范注入且严禁写项目 `AGENTS.md` 或修改 `.git/info/exclude`、`spawn_worker` 动态名录注入及子进程插件隔离）；在 `apps/cli` 实现 `rundo config set/get/list/import/reset` 命令集、`--non-interactive` 无 TTY 静默启动、支持交互确认及 `--auto-install` 自动代装外部 Agent 的 `rundo init` / `rundo agent add`、`safety-fuse.ts`（`fs.realpath` 目录白名单与高危命令拦截）、任务前 `git stash create` 快照与 `/rollback` 一键回滚及 `~/.rundo/daemon.sock` 本地套接字，配置 `tsup` 输出内联全部运行依赖的纯 ESM 单文件产物。完成后运行 `pnpm check` 与 `pnpm smoke` 验证通过。”

### 阶段 2 指令：注意力优先 Web Workspace 与渐进披露 Settings
> “请基于 `docs/rundo-master-spec.md` 执行 **阶段 2**，保持 `pnpm check` 与 `pnpm smoke` 通过：
> 1. 将 `extensions/vscode` 归并至 `apps/vscode-extension` 并更新 `pnpm-workspace.yaml`。
> 2. 重构 `apps/web`（及 `apps/vscode-extension` 聊天底栏）为注意力优先工作空间：收敛 Web 路由为 `/` 与 `/chat`，严格落实主会话与 Worker 会话信息隔离铁律（主对话流隐藏思考过程与工具入参，仅展示结论、计划/审批卡片、Agent 交接分割线、结果回滚/规则沉淀快捷按钮与单行紧凑进度条；点击具体 Worker 才展示思考链与实时终端流）；实现顶部脉搏条、左侧「等待人工介入」置顶收件箱、后端离线友好引导页及右侧 Live Canvas 局部 Diff 勾选。
> 3. 聊天输入框底栏 1:1 复刻 OpenAI Codex 双胶囊交互：左侧为权限三档菜单（`请求权限` / `帮我请求` / `完全访问权限`，琥珀色警示态，严格遵循父传子透传、只降不升）；右侧为模型与推理弹出浮层（顶部 `✨ 自动智能匹配`，中间将已接入且健康的 `Agent · Model` 打平为一级单列列表，底部横向分段条切换 `Low / Medium / High / Extra High` 推理程度）。
> 4. 实现渐进披露 4 分区 Settings 弹窗（Auto-save）：仅渲染已接入 Agent 的认证卡片与健康熔断状态（未接入收纳进 `+ 接入新 Agent` 弹窗），支持配置主脑 Agent 与主备 Failover 链、编辑全局规范（仅作首轮内存前缀注入）、生成 `rundo pair` 配对码、提供 `[+ 添加无头/沙盒节点]` 一键导出 `rundo config import` 配置包及设置预算与步数熔断阈值。”

### 阶段 3 指令：统一会话交接、防串线合流与真实飞书渠道
> “请基于 `docs/rundo-master-spec.md` 执行 **阶段 3**，保持 `pnpm check` 与 `pnpm smoke` 通过：
> 1. 在 `packages/core` 中实现统一会话交接原语 `handoffSession`（完整支撑：手动切换不同 Agent、检测到任务复杂度跃迁自动升档、子任务连续失败 2 次自动升档以及限流/欠费熔断接力），实现防串线多 IM 自动合流路由（Thread 强绑定 + 正交意图门禁过滤无关闲聊 + 多任务并行轻量语义匹配 + 串行 `steer` 并发锁与结算前未读人类消息门禁）、审批状态乐观锁（`version` 校验）、零在线节点即时友好反馈提示以及被动熔断器（`429` 冷却 60 秒切备用懒恢复，`401/402` 额度耗尽硬摘除并推送续期提醒），并用 Vitest `vi.useFakeTimers()` 编写完整单元测试。
> 2. 在 `packages/channels` 接入真实飞书 Bot SDK（支持卡片按钮回调、400ms 卡片节流合并刷新及超 4000 字符自动转为附件链接，主对话卡片严格隐藏思考过程），并使用 MSW 编写网络拦截断言测试。
> 3. 配置 `apps/server` 构建时自动内嵌 `apps/web` 静态资源实现单容器启动，并完成 `apps/vscode-extension` 通过 UDS 本地套接字直连 `Execution Node` 的联调。”

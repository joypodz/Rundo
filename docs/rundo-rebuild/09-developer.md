# 一条命令打开 Rundo

2026-12-13 · [重构方案](README.md) · [从源码开发](../local-dev-entry.md) · [安装与移除](../../apps/cli/INSTALL.md) · [复核步骤](06-reproduce.md)

## 结论

**安装后直接输入 `rundo`。** 第一次确认本机程序和独立工作区，以后打开浏览器继续工作。有明确用途再使用 `doctor`、`setup`、`start` 或 `try`。在聊天中保留一个输入框，活动、结果、补充和审批都围绕同一项工作。命令行负责启动、诊断、配置和自动化。现阶段不维护第二套终端聊天渲染器。

源码开发的最短路径是首次 `npm run dev:setup`，此后 `pnpm dev`。要联调已登录的本机 Codex，直接 `pnpm dev:codex`。系统 pnpm 无法切换到所需版本时，日常也可以用 `npm run dev`、`npm run dev:codex`。普通用户不需要克隆仓库、安装 pnpm 或编辑登记文件。

## 主流做法与适用范围

| 参照 | 官方路径体现的选择 | Rundo 采用的做法 |
|---|---|---|
| [Codex CLI](https://developers.openai.com/codex/cli/) 和 [Claude Code](https://code.claude.com/docs/en/quickstart) | 安装后以短命令进入交互，账号登录独立于每次任务 | 产品名就是日常入口。安装、连接网页、登录执行端、批准任务分开 |
| [Gemini CLI](https://geminicli.com/docs/get-started/installation/) | 提供多种安装与调用路径 | 全局安装支持长期使用。受信本地包可以经 npm exec 临时执行 |
| [OpenClaw 的引导](https://docs.openclaw.ai/cli/onboard) | 首次配置有明确向导，日常使用不用重复回答 | 首次展示路径和授权影响，默认回车取消。已有登记直接复用 |
| [npm bin](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#bin)、[npm exec](https://docs.npmjs.com/cli/v11/commands/npm-exec/)、[npm init](https://docs.npmjs.com/cli/v11/commands/npm-init/) | 可执行命令、临时执行包和初始化项目各有职责 | 安装一个包，提供 `rundo`。不向当前工作目录写入脚手架。未来创建插件项目才适合 `create-rundo-plugin` |
| [pnpm install](https://pnpm.io/cli/install)、[pnpm run](https://pnpm.io/cli/run)、[Turborepo](https://turborepo.com/docs/crafting-your-repository/developing-applications) | 安装依据锁文件，任务接受参数，持续进程有自己的生命周期 | 首次显式安装。开发由一个前台监督进程管理。Turbo 继续负责编译和类型检查 |
| [Vite 开发服务器](https://vite.dev/config/server-options)、[Node Inspector](https://nodejs.org/learn/getting-started/debugging)、[VS Code 调试](https://code.visualstudio.com/docs/nodejs/nodejs-debugging) | 快速反馈和可附加的调试入口 | 保留同源 Hono 页面和实际运行端，样式单独更新。Inspector 只给本机合成预览 |
| [开发与生产一致性](https://12factor.net/dev-prod-parity)、[Google 代码审查](https://google.github.io/eng-practices/review/reviewer/looking-for.html) | 从真实使用路径核对依赖、设计、复杂度和测试 | 同一套页面和审批接口同时经过开发、构建、脱离仓库安装三条路径 |

这些是产品和工程选择的公开样本，不能用来推断市场占有率，也不能替代本机验证。只有命令名称可以直接借鉴。Rundo 面向长期运行的个人工作、多执行端和原线程审批，Web 更适合展示并行活动、完整指令和产物。若将来有明确的远程纯终端使用需求，先给同一 API 增加命令行客户端，再评估完整的 TUI。

## 包和进程的分工

```text
安装版 rundo                     源码开发脚本
  首次登记 / 诊断 / 启动            临时预览 / 本机程序 / 显式已有登记
                ↘              ↙
             同一回环服务和 Web IM
        身份、工作区、原线程、审批、调度
             SQLite 账本与任务回执
                        ↓
           执行驱动 → ACP → 本机程序
```

[安装入口](../../apps/cli/launcher.mjs)让帮助、版本和管理命令避开 Web 启动。应用部分按需加载。现有管理 CLI 保留两文件、无外部运行时依赖、500,000 字节上限的单独检查。新[打包命令](../../apps/cli/pack.mjs)额外构建实际 Web 运行端和插件清单子进程。动态模块按需加载。打包前捕获浏览器函数源，防止构建器改名后破坏嵌入的页面脚本。独立安装验收逐字比较六个页面和静态资源。

本机包包含冻结版本的 ACP 桥接文件及第三方声明，不分发原生 Codex。只允许生产入口、构建生成的模块、包说明和许可文件进入 tarball。无安装钩子，无运行时 npm 依赖。安装、初始化和运行分开，安装不会创建用户账本、打开网页或触发登录。

[管理命令](../../apps/cli/src/production-cli.ts)与[安装版服务启动](../../apps/server/src/terminal/installed.ts)是两个独立入口。打包时组合，运行时按命令加载。两边通过 `@rundo/protocol/local-codex` 共享[本机登记格式与写入](../../packages/protocol/src/local/codex.ts)，通过 `@rundo/protocol/local-paths` 复用私有目录检查。桌面配对经 `@rundo/core` 公开入口取得授权策略。实验性的 ACP 方法只允许在 [stdio 适配器](../../packages/agent-drivers/src/node/acp-stdio.ts)运行时加载。生产依赖测试会遍历安装版以及独立服务端入口。

[首次引导](../../apps/server/src/terminal/local-onboarding.ts)打印经过校验的程序路径和目录。首次同意后在数据目录旁新建随机命名的空工作区。可以显式登记独立目录。现有配置损坏时报告问题，不能换成其他程序继续运行。配置文件私有且首次发布不覆盖同名文件。更新程序要退出旧服务并显式 `rundo setup --refresh`，仅处理向导认可的简单登记。高级登记仍由其原管理路径维护。工作区身份、进程或适配器身份变更会使原执行许可失效。

本地安装和开发各用自己的兑换路由。一次性链接仅限本机同源浏览器，5 分钟有效，每次签发替代前一条未用的主链接。浏览器使用独立的 8 小时短期会话，同进程最多保留 16 份。重启使旧会话失效。持久所有者令牌不写入浏览器链接。安装版非交互启动只输出普通地址。开发自动化仍保留既有的临时链接输出契约，应把 stdout 视为敏感信息。

## 为什么开发分成两个常用命令

一个默认按钮同时兼顾零凭据开发和真实账号调用，会让数据库来源、费用及授权对象依赖机器状态。`dev` 固定提供临时预览。`dev:codex` 明确表达真实联调意图，仍使用空工作区，发送前仍需批准。正式使用选择 `rundo`，重启后保留历史。已有部署需显式 `--driver=registered`，原自动选择顺序可用 `--auto`。

[监督进程](../../scripts/dev.mjs)合并连续的文件变化。临时运行端里的[开发预览](../../scripts/dev-preview.ts)用短生命周期 Worker 重新加载 Web 模块。有效版本才替换上一版，避免常驻进程反复导入带时间戳的模块。最多八条开发刷新流，流只含版本号。样式原地更新。未操作页面可重新载入，已有输入或交互时由人选择刷新。服务端改动等待安全重启并撤销旧凭证。已有登记模式保持原本的安全重启路径。这里没有通用组件级 HMR。

这台 Intel Mac 的全局原生 pnpm 12.28.0 报告没有匹配的 11.25.0 原生程序。仓库版本保持不变。[首次设置脚本](../../scripts/dev-setup.mjs)按 `packageManager` 选择已匹配的 pnpm 或由 npm 临时运行同版本 JavaScript 包。实际测试分别从空依赖目录走完 pnpm 和 npm 路径。离线测试使用预热的软件包缓存，不能当作首次公网下载时间。

## 真实适配器揭示的两个差异

1. [官方 ACP 桥接配置](https://github.com/agentclientprotocol/codex-acp/blob/main/readme-dev.md)支持 `CODEX_PATH`。Rundo 将已核对的物理路径和文件身份绑定到该次登记。不会借用父进程的 API Key，或在指定路径失效时改用桥接包自带的程序。macOS 只对两个已知应用安装路径检查官方发布者及严格签名，保留其他路径的原权限要求。参见 [Apple 代码签名说明](https://developer.apple.com/library/archive/technotes/tn2206/)。
2. 锁定的 `@agentclientprotocol/codex-acp@2.13.0` 在实测中可以先发 running，再给出用户文本块和插入回执。它也可能为生成标题创建额外的模型回合。[适配代码](../../packages/agent-drivers/src/node/acp-echo.ts)只在已绑定且识别出的桥接会话中接受对应顺序，核对同一会话、插入 ID、文本和分块顺序。收到 idle 或不相干的输出就丢弃前置状态。支持标题操作时，在发送正文前为新会话写入固定标题 Rundo。标题确认失败则不发送。测试验证一次批准只产生一次 `turn/start`。这个结论限定于当前桥接版本和合成场景，不承诺真实模型内部调用次数。

## 验收与公开发布

| 步骤 | 可复验的完成条件 |
|---|---|
| `pnpm check`、`pnpm build` | 类型检查、单元与集成测试、生产构建成功。真实供应商测试单列 |
| `pnpm pack:cli` | [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/) 生成本机预览包。检查入口、依赖图、文件清单、大小和摘要 |
| [独立安装](../../scripts/proof-installed-cli.mjs) | 在空目录和独立 npm 前缀离线执行、安装、取消引导、确认登记、重启、更新、拒绝旧审批、卸载并保留数据。使用随包真实适配器与合成本机程序 |
| [开发验证](../../scripts/proof-dev-preview.mjs) | 冻结安装、隔离旧配置、样式变化、编译失败恢复、草稿保留、回环调试端口、真实适配器和合成程序。`--npm` 另测系统 npm 入口 |
| [Linux 浏览器门禁](../browser-release-gate.md) | 在固定、独立核验过的 Linux 工具和浏览器上执行完整发布流程。macOS 的本地浏览器验证单列 |
| 人工真实账号验收 | 按[登录说明](https://developers.openai.com/codex/auth/)核对所选程序。进入浏览器，批准一条无读写请求并看到真实结果。发现程序、签名通过和握手均不足以证明账号真实可用 |

当前交付为 `@rundo/cli@0.1.0-preview.1` 私有包，没有向公共 registry 发布。公开分发前需确认包名与发布权限、项目许可和依赖清单，在目标平台跑上述验证，单独审批发布。优先用 [npm 可信发布](https://docs.npmjs.com/trusted-publishers/)关联发布工作流，避免给运行时长期发布令牌。后续桌面封装的价值取决于缺少 Node 的用户比例、更新成功率与原生通知需求。现在先保留轻量、可离线检查的安装包。

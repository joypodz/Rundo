# Rundo

Rundo 把任务接单、审批、调度、进度和交付放在一个控制平面，让 Codex 等现成 Agent 在你自己的环境中执行。默认用 SQLite，不需要 PostgreSQL、Redis 或容器。

[Web IM 扩展与多 Agent 登记](docs/rundo-rebuild/05-extension-guide.md) · [Codex 桌面入口](integrations/codex/README.md) · [设计、复核与验收](docs/rundo-rebuild/README.md)

## 快速开始

macOS 和 Linux 需要 Node.js 24.4+。开发仓库锁定 pnpm 11.25.0。选择与你当前目的相符的一行即可。

| 目的 | 命令 |
|---|---|
| 第一次从源码预览 | `npm run dev:setup` 或 `pnpm dev:setup` |
| 日常调试界面，无需账号 | `pnpm dev` 或 `npm run dev` |
| 在浏览器使用已安装的本机 Codex | `pnpm dev:codex` 或 `npm run dev:codex` |
| 安装独立预览包后使用 | `rundo` |

首次设置按冻结锁文件安装依赖，用 npm 启动时可临时取得锁定的 pnpm。无需改全局版本。日常命令不安装依赖，也无需填写 `server.json`。本机交互终端默认打开浏览器，按 `o` 可以重开。未显式指定运行端时，日常预览使用独立工作区、临时 SQLite 和合成对端。已有 `RUNDO_DEV_*` 选择的处理见[本地开发](docs/local-dev-entry.md)。

## 独立使用 rundo

有已登录的本机 Codex 和可信预览包即可。包可从交付附件取得，也可在安装开发依赖后用 `pnpm pack:cli` 生成。以下从仓库根目录安装，使用附件时换成实际文件路径。

```sh
npm install --global --ignore-scripts ./dist/npm/rundo-cli-0.1.0-preview.1.tgz
rundo
```

首次核对 Codex 路径、独立空工作区和数据目录，按 `y` 确认。以后直接 `rundo`，保留工作记录。用 `rundo doctor` 做只读检查。当前为本地预览包，未发布到 npm。详见[安装、升级与移除](apps/cli/INSTALL.md)和[入口设计与发布验收](docs/rundo-rebuild/09-developer.md)。

## 先试用聊天和活动

用 `pnpm dev` 在临时工作区试用。进入聊天页后直接输入文字，按 Enter 或点发送箭头。Shift + Enter 换行。

- 输入 `/help` 查用法、`/status` 查当前页面已载入的任务。完整的简短提问如「现在有几个任务在跑？」也能就地回答。
- 发送「帮我整理这周的项目进展」会在 Rundo 保存一条独立请求。默认先核对执行体、正文及附加规则，再点「批准执行」。聊天里说「批准」没有授权作用。
- 点「＋」添加文本文件、挑选文件夹内的文件、引用回复或继续已有任务。点旁边的[审批方式](docs/rundo-rebuild/12-composer-preferences.md)切换「请求审批」和「帮我审批」。新任务默认先请求审批。锁定版 Codex 还提供单次「完全审批」，会开放工作区外的读写和联网权限，启动前必须单独确认。
- 点右下角的 Agent 或模型名打开推理滑杆，再点浮层内的模型名切换模型或 Agent。新任务默认沿用这套选择，也可单独设置「新任务默认」，或在「＋ → 交办新任务」中只改一次。运行中，输入框为空时发送键换成停止键。
- 同一浏览器来源按用户、工作区和登记版本记住普通偏好。刷新后不会沿用启动授权或完全访问权限。需要连续发送原文时，重新选择「帮我审批」。运行期间的操作由执行端控制，详见[发送权限与回执](docs/rundo-rebuild/10-send-review.md)。
- 个人页面只保留一个[主会话](docs/rundo-rebuild/11-main-session.md)。点「换个话题」清空当前展示，后台任务继续。点原消息下的「任务概览」查看进展，主会话继续接收其他回复。刷新后需主动查看历史正文。
- 点右上角「活动」查看待办、进行中和最近完成。可以按来源筛选，点「全部历史」翻页。宽屏右侧并排显示，手机用抽屉。网页历史标题默认隐藏，点眼睛图标临时显示可用的首行。只有点「核对完整申请」或「查看 Agent 回复」才会在概览中展开相应正文。
- [同时用网页和钉钉](docs/personal-agent-channels.md)时，待办集中在「活动」。群里只有登记成员在允许的群 @机器人才会接单。正文各自保留，完成回到原处。输入 `/inbox` 或「钉钉有哪些待办」可直接查看数量。[配置钉钉、飞书、Telegram 和 Slack 的回传](docs/runtime-configuration.md#钉钉和原路回传)。
- 新任务不会自动附带上文。本机 Web 能建议把追问交给当前话题里的同一件事。输入框出现「发到」时可改选或另起任务。补充单独批准，本轮正常结束后再送入原会话。任务结束后可预览引用，再决定是否创建新任务。详见[Dot、DeepSeek 与 Rundo 的消息归属和实测](docs/dot-superagent-routing.md)。

打开右上角「对话设置」或左上角的侧栏，在「扩展与设置」中创建自己的常用草稿、带个人清单的侧栏页面，或导入[每周回顾示例](examples/web-extensions/weekly-review.json)。普通扩展可以设置偏好、填写可编辑的文字和打开活动。勾选清单不触发批准或执行。要向执行体选择器添加可信的本机 ACP 登记，请看[接入说明](docs/rundo-rebuild/05-extension-guide.md)。

## 在浏览器验证真实 Codex

1. 运行 `npm run dev:codex`。终端会列出所选本机程序。需要指定版本时，用 `npm run dev:codex -- --codex-path /程序绝对路径`。加 `--doctor` 可先做只读检查。
2. 进入聊天页，可选「检查 Codex 接入」。若提示未登录，用终端列出的 Codex 程序执行 `login`。浏览器的一次性链接只用于连接 Rundo，5 分钟有效，请勿分享。
3. 发送「只回复 OK，不读取或修改文件」，核对并点「批准执行」。同一个任务出现真实回复和完成状态时，才算跑通。临时工作区是起始目录，实际文件权限取决于本机 Codex 配置。

如果卡在启动阶段，先看当前消息的状态。明确「消息未发出」时可检查连接、带回原文。显示「待核对」时请先核对本机 Agent，避免重复执行。旧临时服务有在途任务时不会热重载。要验证新版可另开终端运行同一命令，新旧临时工作区相互独立。

连续发送时，在「执行记录」里分别看批准后的排队、启动和首段等待耗时。若本机 Codex 反复重连 WebSocket，且使用 OpenAI 默认服务，可试 `npm run dev:codex -- --codex-https`。自定义网关或企业路由请保留原连接方式。详见[连发诊断、实测与架构对照](docs/web-im-codex-latency.md)。

其他已安装的 ACP 可执行文件：`pnpm dev --driver=custom --adapter /绝对路径/程序`。想从终端选择可用模式，运行 `pnpm dev --select`。支持带分隔符的旧写法；[选择优先级、环境变量及验收边界](docs/local-dev-entry.md)。

已安装本机 Ollama 模型？可选用[纯文本模型聊天](docs/local-model-chat.md)，不创建任务，也不调用 Codex。

## 开发快捷键

| 按键 | 行为 |
|---|---|
| `o` / `l` | 生成新的单次登录链接并打开浏览器 / 只显示新链接 |
| `d` | 主动开启或关闭[桌面入口配对](integrations/codex/README.md)。支持该功能的本机 SQLite 开发运行端默认关闭连接 |
| `a` | 选择 Agent 或测试驱动；没有排队或在途任务时切换，监听会短暂重开 |
| `r` | 输入 `reset` 确认后重建本次临时工作区和账本；不清理已有登记，执行中的任务会阻止重置 |
| `q` / Ctrl+C | 退出并清理本次启动器创建的临时数据；不清理已有登记或 Codex 登录 |

这些快捷键只在交互终端启用。临时模式支持 CSS 即时更新，界面脚本改动会在无输入时刷新。正在编辑时提示手动刷新。服务端改动等执行安全结束再重启，按 `o` 重新连接。详见[开发调试](docs/local-dev-entry.md)和[运行配置](docs/runtime-configuration.md)。

## 更多开发与验收命令

用 `pnpm dev --driver=qoder --adapter /absolute/path/to/qoder` 检查已安装的 Qoder（或从选择菜单进入）。Rundo 自动附加 [Qoder 官方要求](https://docs.qoder.com/cli/acp)的 `--acp`，不自动安装或发起登录。在聊天页点「检查已登记 Agent」查看握手结果。当前运行端需要 ACP v2，不会自动降级；实机 Qoder 会话尚未验收。

`pnpm dev --driver=fake` 使用同一开发入口和聊天界面，不调用外部 Agent。默认模拟流式回复；可加 `--scenario=approval` 验证审批，或选择 `stream`、`artifact`、`failure`、`timeout`。自动化测试使用隔离的测试替身和合成数据，不读取现有工作区凭据。没有单独的 Mock 演示服务入口。

| 命令 | 用途 |
|---|---|
| `pnpm test` | 单元与集成回归，包含早期独立运行的冒烟覆盖 |
| `pnpm test:watch` / `pnpm test:ui` | 监视测试变更 / 在 Vitest UI 中检查测试（首次加载工具需要联网） |
| `RUNDO_TEST_REAL=1 pnpm test:real` | 显式运行本机真实 Codex 回归；需已安装可信 ACP 适配器和已登录的 Codex |
| `pnpm typecheck` / `pnpm check` | 类型检查 / 类型检查加默认测试 |
| `pnpm dev --inspect` | 在回环地址开启 Node 调试，仅限合成预览 |
| `pnpm build` | 构建生产产物，不启动服务 |
| `pnpm pack:cli` | 独立打包 CLI、本机服务与 Web，输出至 `dist/npm` |
| `pnpm clean` | 清理构建产物 |

真实回归经浏览器使用的本机 HTTP API 验证接单、审批和回复，不替代上面的人工浏览器验收。若未自动发现适配器，可用 `RUNDO_TEST_CODEX_ADAPTER=/absolute/path` 指定入口。

[仓库目录](docs/project-layout.md) · [验收说明](docs/acceptance.md) · [本机及部署验收](docs/v21-local-acceptance.md) · [V2.2 已实现与待验证范围](docs/v22-acceptance-checklist.md)

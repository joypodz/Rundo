# Rundo

Rundo 把任务接单、审批、调度、进度和交付放在一个控制平面，让 Codex 等现成 Agent 在你自己的环境中执行。默认用 SQLite，不需要 PostgreSQL、Redis 或容器。

## 快速开始

在 macOS / Linux 上使用 Node.js 24.4+ 和 `package.json` 指定的 pnpm 版本。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端打印的本机地址。`/chat` 是聊天界面，`/` 是完整工作台。已有 `server.json` 时先校验并沿用配置；没有配置时，启动器会探测已安装的 Codex ACP，并为当前会话创建临时工作区和 SQLite 账本，不需要手写配置。找不到可信适配器时，交互终端会先展示安装选项，由你确认。若已有配置启动失败，可用 `pnpm dev --doctor` 诊断。

已安装本机 Ollama 模型？可选用[纯文本模型聊天](docs/local-model-chat.md)，不创建任务，也不调用 Codex。

## 在浏览器验证真实 Codex

1. 用 `pnpm dev -- --driver=codex` 显式选择 Codex，或用 `pnpm dev -- --select` 在终端切换模式。其他可信 ACP 适配器可直接指定：`pnpm dev -- --driver=custom --adapter /absolute/path`。临时模式不是操作系统沙盒。
2. 打开终端给出的本机聊天链接，先点「检查 Codex 接入」。回环链接的临时登录码在 5 分钟内只能用一次，打开后浏览器会立刻从地址栏移除，只在当前标签页保留开发会话凭据。不要分享链接。直接打开不带登录码的页面时，仍可手动输入本机令牌。Rundo 登录不代表 Codex 已登录；可用 `pnpm dev --login-status` 查看随适配器安装的 Codex 状态，用 `pnpm dev --login` 或已安装的 `codex login` 完成登录，再回到页面检查。
3. 输入「只回复 OK，不读取或修改文件」。点「交给 Agent」，查看待执行任务并批准。收到实际回复才算真实链路通过；握手成功或测试驱动的回执都不算。

## 开发快捷键

| 按键 | 行为 |
|---|---|
| `o` | 生成新的单次登录链接并打开默认浏览器 |
| `a` | 选择 Agent 或测试驱动；没有排队或在途任务时切换，监听会短暂重开 |
| `r` | 输入 `reset` 确认后重建本次临时工作区和账本；不清理已有登记，执行中的任务会阻止重置 |
| `q` / Ctrl+C | 退出并清理本次启动器创建的临时数据；不清理已有登记或 Codex 登录 |

这些快捷键只在交互终端启用。修改源码后，服务会等执行空闲再重新加载，保留账本里的待批任务。浏览器不做热模块替换，需要时刷新页面并按 `o` 重新登录。部署和已有运行目录的配置见[生产启动配置](docs/runtime-configuration.md)。

## 无账号验证

用 `pnpm dev -- --driver=qoder --adapter /absolute/path/to/qoder` 检查已安装的 Qoder（或从选择菜单进入）。Rundo 自动附加 [Qoder 官方要求](https://docs.qoder.com/cli/acp)的 `--acp`，不自动安装或发起登录。在聊天页点「检查已登记 Agent」查看握手结果。当前运行端需要 ACP v2，不会自动降级；实机 Qoder 会话尚未验收。

`pnpm dev -- --driver=fake` 使用同一开发入口和聊天界面，不调用外部 Agent。默认模拟流式回复；可加 `--scenario=approval` 验证审批，或选择 `stream`、`artifact`、`failure`、`timeout`。自动化测试使用隔离的测试替身和合成数据，不读取现有工作区凭据。没有单独的 Mock 演示服务入口。

| 命令 | 用途 |
|---|---|
| `pnpm test` | 单元与集成回归，包含早期独立运行的冒烟覆盖 |
| `pnpm test:watch` / `pnpm test:ui` | 监视测试变更 / 在 Vitest UI 中检查测试（首次加载工具需要联网） |
| `RUNDO_TEST_REAL=1 pnpm test:real` | 显式运行本机真实 Codex 回归；需已安装可信 ACP 适配器和已登录的 Codex |
| `pnpm typecheck` / `pnpm check` | 类型检查 / 类型检查加默认测试 |
| `pnpm build` | 构建生产产物，不启动服务 |
| `pnpm clean` | 清理构建产物 |

真实回归经浏览器使用的本机 HTTP API 验证接单、审批和回复，不替代上面的人工浏览器验收。若未自动发现适配器，可用 `RUNDO_TEST_CODEX_ADAPTER=/absolute/path` 指定入口。

[仓库目录](docs/project-layout.md) · [验收说明](docs/acceptance.md) · [本机及部署验收](docs/v21-local-acceptance.md) · [V2.2 已实现与待验证范围](docs/v22-acceptance-checklist.md)

# Rundo

Rundo 把任务接单、审批、调度、进度和交付放在一个控制平面，让 Codex 等现成 Agent 在你自己的环境中执行。默认用 SQLite，不需要 PostgreSQL、Redis 或容器。

## 快速开始

在 macOS / Linux 上使用 Node.js 24.4+ 和 `package.json` 指定的 pnpm 版本。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端给出的**本机聊天链接**。没有 `server.json` 也能启动：Rundo 先看是否已有私有登记，再找可信的 Codex ACP 适配器；临时模式使用独立工作区和 SQLite，不改你的仓库。不需要在网页里填路径或令牌。如果没有适配器，交互终端里的 `pnpm dev` 先给出**只读接入指南**的本机链接，按 `o` 打开。此时不安装、不执行，也不偷偷切换 Fake。按 `q` 退出后，可用下面的 Codex 命令显式选择和确认安装。无 TTY 时，默认命令解释缺什么并退出；需要无头预览这份指南可用 `pnpm dev --guide`。

## 在浏览器验证真实 Codex

1. **选运行端（通常不用选）。** `pnpm dev` 的官方 Codex ACP 适配器默认使用它自带的 Codex，未必是你平时输入 `codex` 时的那一份。要验证 **PATH 里的本机 Codex**，在 macOS/Linux 上运行：
   ```sh
   pnpm dev --driver=codex --codex-path "$(command -v codex)"
   ```
   `codex` 是执行端，`codex-acp` 是连接 Rundo 的桥，两者不能互换。也可用环境变量指定：`RUNDO_DEV_DRIVER=codex RUNDO_DEV_CODEX_PATH=/绝对路径/codex pnpm dev`。已有适配器但未被发现，用 `--adapter /绝对路径/入口.js`。不确定选中了什么，给**同一命令**加 `--doctor` 做只读检查。
2. **打开链接。** 终端的 `/chat` 链接仅限本机、5 分钟有效且只能兑换一次，请勿分享。`/` 是工作台。可选点「检查 Codex 接入」验证 ACP 握手和可用的登录状态；这不是选择 Agent 的必要步骤，也不会开始任务。Rundo 网页登录不等于 Codex 登录。若使用适配器默认 Codex，运行 `pnpm dev --login-status` / `pnpm dev --login`；若显式指定本机 Codex，通过该执行文件自己的 `login` 登录。
3. **验证一次真实执行。** 输入「只回复 OK，不读取或修改文件」，点「交给 Agent」，核对并批准这次任务。看到同一个任务收到真实回复并完成，才算本机链路通过。临时工作区不是操作系统沙盒。

其他已安装的 ACP 可执行文件：`pnpm dev --driver=custom --adapter /绝对路径/程序`。想从终端选择可用模式，运行 `pnpm dev --select`。支持带分隔符的旧写法；[选择优先级、环境变量及验收边界](docs/local-dev-entry.md)。

已安装本机 Ollama 模型？可选用[纯文本模型聊天](docs/local-model-chat.md)，不创建任务，也不调用 Codex。

## 开发快捷键

| 按键 | 行为 |
|---|---|
| `o` | 生成新的单次登录链接并打开默认浏览器 |
| `a` | 选择 Agent 或测试驱动；没有排队或在途任务时切换，监听会短暂重开 |
| `r` | 输入 `reset` 确认后重建本次临时工作区和账本；不清理已有登记，执行中的任务会阻止重置 |
| `q` / Ctrl+C | 退出并清理本次启动器创建的临时数据；不清理已有登记或 Codex 登录 |

这些快捷键只在交互终端启用。修改源码后，服务会等执行空闲再重新加载，保留账本里的待批任务。浏览器不做热模块替换，需要时刷新页面并按 `o` 重新登录。部署和已有运行目录的配置见[生产启动配置](docs/runtime-configuration.md)。

## 无账号验证

用 `pnpm dev --driver=qoder --adapter /absolute/path/to/qoder` 检查已安装的 Qoder（或从选择菜单进入）。Rundo 自动附加 [Qoder 官方要求](https://docs.qoder.com/cli/acp)的 `--acp`，不自动安装或发起登录。在聊天页点「检查已登记 Agent」查看握手结果。当前运行端需要 ACP v2，不会自动降级；实机 Qoder 会话尚未验收。

`pnpm dev --driver=fake` 使用同一开发入口和聊天界面，不调用外部 Agent。默认模拟流式回复；可加 `--scenario=approval` 验证审批，或选择 `stream`、`artifact`、`failure`、`timeout`。自动化测试使用隔离的测试替身和合成数据，不读取现有工作区凭据。没有单独的 Mock 演示服务入口。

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

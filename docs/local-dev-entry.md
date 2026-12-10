# 本地开发只用一个入口

首次 `pnpm install --frozen-lockfile`，之后运行 `pnpm dev`。根 `package.json` 将官方 Codex ACP `2.13.0` 固定为开发依赖，所以第一次安装会下载适配器和当前平台的 Codex 二进制；这不会把它们打进 Rundo 的生产产物。启动器只负责解析选项和启动，不下载软件或登录账号。所有命令都在自己的电脑上运行。

安装依赖和启动服务是两步。工作区采用 [pnpm 的 `verifyDepsBeforeRun: warn`](https://github.com/pnpm/pnpm/blob/main/pnpm/docs/settings/build.md#verifydepsbeforerun)：即使换了 HOME 或 pnpm store，启动前发现安装记录不匹配也只警告，不会擅自重装或替换 `node_modules`。若真的缺依赖，命令仍会失败；先显式运行 `pnpm install --frozen-lockfile` 修复，再运行 `pnpm dev`。

## 选择顺序（启动和 --doctor 共用）

| 顺序 | 输入 | 说明 |
| --- | --- | --- |
| 1 | `--driver`、`--adapter`、`--codex-path` | 命令行优先。支持 `--key=value`、`--key value`，以及兼容的 `pnpm dev -- --driver=codex`。 |
| 2 | `RUNDO_DEV_DRIVER`、`RUNDO_DEV_ADAPTER`、`RUNDO_DEV_CODEX_PATH` | 只给本地开发启动器，不作生产配置。显式切换到不同 driver 不继承另一个 driver 的路径；不传 driver 而只指定路径，默认 Codex。 |
| 3 | 现有私有登记 | 未选 driver 时，检查 `RUNDO_HOME`（或 `RUNDO_DAEMON_DIR`，默认 `~/.rundo`）内的 `server.json`。发现损坏配置或不兼容的部署设置时报告具体错误，不掩盖生产配置问题。 |
| 4 | 已安装的 Codex ACP | 正常 `pnpm dev` 先取项目 `package.json` 精确锁定且已安装的版本，而非旧 `~/.rundo-adapters/codex`。项目适配器和入口均缺席（或直接运行 Node 且 PATH 不含项目的 `node_modules/.bin`）才查旧私有安装与其他可信 PATH。项目安装损坏或版本不符时，提示重新执行冻结安装，不悄悄回退。不会运行同名 shell shim，也不会删除或迁移旧安装。独立的 `codex` 不等于 ACP 适配器。仅显式 `--driver=fake` 或终端选择才进入测试模式。 |

`--select` 是终端人工选模式，覆盖环境变量；不能与显式 driver/adapter 或 doctor 混用。非 TTY 请使用参数或环境变量。显式提供不可用入口、重复参数或不适用于所选模式的参数时失败，不尝试别的 Agent。自检不启动监听、Agent、登录或任务；缺适配器时退出非零，提示运行冻结安装或使用已有入口。启动器不会安装依赖或登录。

自检会标明来源。开发时的 `--doctor`、`--login` 和 `--login-status` 与所选 Codex 开发入口遵循相同的适配器优先级。例如 `pnpm dev --login-status --adapter /绝对路径/入口.js`，或用 `RUNDO_DEV_ADAPTER`；账号命令只调用该适配器经包清单验证的配套 Codex，不会转向另一份安装。生产 `rundo try` / `init` / `up` 的策略不变。

## 我要用哪一份 Codex？

- 仅需通过适配器运行：`pnpm dev --driver=codex`。由适配器选择其运行端；官方安装默认使用其依赖的 Codex。
- 已有自己的 Codex：`pnpm dev --driver=codex --codex-path "$(command -v codex)"`。该文件必须已安装且可执行。启动器将物理路径和文件身份绑定到本次私有登记，只向所选 ACP 子进程设置 `CODEX_PATH`；不会继承整个 shell 环境。更新/替换该文件后须重新启动和核对，不降级使用其他版本。
- Homebrew 等安装方式可能通过符号链接提供 `codex`。Rundo 检查链接的实际目标，也检查其上级目录；若报告目录允许组内或其他用户写入，不用为了 Rundo 修改 Homebrew 权限。只验收网页流程时，去掉 `--codex-path`，并取消 `RUNDO_DEV_CODEX_PATH`（若已设置），运行 `pnpm dev --driver=codex`。这让适配器选择版本，并不验证指定的 Homebrew Codex。
- 适配器在自定义位置：`pnpm dev --driver=codex --adapter /absolute/path/to/dist/index.js`；可与 `--codex-path` 并用。显式选择的 JS 是你信任的入口；第三方代码是否遵循 CODEX_PATH 由该适配器决定，Rundo 不会将其当作官方实现。普通 ACP 进程用 `--driver=custom --adapter /absolute/path/to/program`，Qoder 使用 `--driver=qoder` 加 `--adapter` 自动附加 `--acp`。
- 自动发现、只读自检、登录与执行分别是四个动作。没有真实账号的 CI 使用 Fake/仿真 stdio；Web 取得单次登录链接也不代表真实 Agent 已授权、已运行或可计费。只有用户批准任务后收到归属于这次任务的真实回复，才算真实接入。
- 无登记且未找到可信适配器时，交互终端里的默认 `pnpm dev` 打印 127.0.0.1 的只读接入指南（`o` 打开、`q` 或 Ctrl+C 退出）。页面只提供通用说明，不含主机路径、令牌、输入框或执行接口；不创建临时工作区/账本，不监听安装状态。配置好后重新运行 `pnpm dev`。无 TTY 的默认模式报告缺失并退出；显式 `pnpm dev --guide` 可在同一台机器预览指南，以 `ready:false` 输出链接，Ctrl+C/SIGTERM 停止。明确选择 Fake 仅用于界面测试。

### 手动安装 ACP 适配器

开发默认路径不需要手动安装。如果在旧版开发启动器或独立验收命令中遇到「未找到可信的 pnpm 入口」，优先更新项目并执行 `pnpm install --frozen-lockfile`，不必重装 pnpm。若要单独管理适配器，可把官方包装到一个新的用户目录，不用 `sudo`，也不改 Homebrew 权限：

```sh
ACP_DIR="$(mktemp -d "$HOME/.rundo-codex-acp.XXXXXX")" &&
npm install --prefix "$ACP_DIR" --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org/ @agentclientprotocol/codex-acp@2.13.0 &&
pnpm dev --driver=codex --adapter "$ACP_DIR/node_modules/@agentclientprotocol/codex-acp/dist/index.js"
```

这里 `npm` 只用于手动安装适配器，不改项目依赖或全局 PATH。之后复用同一个 `--adapter` 路径，不用重复安装。若设置过 `RUNDO_DEV_CODEX_PATH`，先取消它，才能用适配器自带的 Codex 验收网页流程。

## 工程依据与后续边界

[pnpm run](https://pnpm.io/cli/run#options) 将脚本名之后的参数传给脚本，无需再开一组别名。[Turborepo](https://turborepo.dev/docs/crafting-your-repository/developing-applications) 适合组织多包开发/构建任务，并不意味着应该缓存长期运行的开发服务。[Vitest projects](https://vitest.dev/guide/projects) 区分无账号默认回归和显式真实联调。[官方 codex-acp v2.13.0 安装与 CODEX_PATH 说明](https://github.com/agentclientprotocol/codex-acp/blob/v2.13.0/README.md#installation) 与 [认证状态说明](https://github.com/agentclientprotocol/codex-acp/blob/v2.13.0/docs/auth-status.md) 定义了桥接器的行为；安装路径和握手都不能证明登录或任务成功。

本次实现选择、诊断、进程绑定、无 Agent 的只读接入指南和对应回归。服务当前在安全时重启，浏览器必要时刷新；真正的浏览器 HMR、CI 命令矩阵、锁定 test:ui 的离线工具依赖不在本次交付中。

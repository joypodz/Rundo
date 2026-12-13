# 开发、调试和真实 Codex 验证

日常调试只启动一个进程组。浏览器页面和 HTTP API 共用同一个随机回环端口，无需配置跨域、数据库或 API 密钥。终端默认打开浏览器，显式 `--no-open`、SSH、CI 和管道模式不自动打开。

## 第一次与日常

| 目的 | 仓库固定的 pnpm | 用系统 npm 启动同一脚本 |
|---|---|---|
| 冻结安装后预览 | `pnpm dev:setup` | `npm run dev:setup` |
| 已安装，日常预览 | `pnpm dev` | `npm run dev` |
| 使用本机 Codex | `pnpm dev:codex` | `npm run dev:codex` |
| OpenAI 默认服务出现 WebSocket 重连时试用 HTTPS 流 | `pnpm dev:codex --codex-https` | `npm run dev:codex -- --codex-https` |
| 只核对本机程序和桥接版本 | `pnpm dev:codex --doctor` | `npm run dev:codex -- --doctor` |
| 仅在回环地址打开调试端口 | `pnpm dev --inspect` | `npm run dev -- --inspect` |

需要 macOS 或 Linux、Node.js 24.4+。首次安装可能访问 npm，下载开发依赖，包括 Codex ACP 2.13.0 及它的原生依赖。`dev:setup` 读 `package.json` 中锁定的 pnpm，使用现成的匹配版本，或经 npm 临时执行该版本的 JavaScript 发行包。Intel Mac 上独立 pnpm 若报告缺少对应原生二进制，可直接选 npm 一列。不要在工作区另跑 `npm install` 生成第二套锁文件。

日常启动不会自动安装。`verifyDepsBeforeRun: warn` 保持依赖不匹配可见。切换锁文件后重新执行首次设置即可。没有环境变量或参数时，预览只用新的临时 SQLite、空工作区加合成样例和测试对端，退出清理。预览标签会标明 Fake。若显式设置过 `RUNDO_DEV_*`，改用 `pnpm dev --driver=fake` 保证本次选择合成对端。

## 在浏览器验证本机 Codex

默认使用 Codex 自身的传输选择。`--codex-https` 仅针对项目锁定的 ACP 适配器和本机原生 Codex，使用独立的 OpenAI provider 标识，去掉选项重新启动即可恢复默认。依赖自定义服务地址、网关或企业路由时不要使用。见[适用条件、登录检查和重试实验](web-im-codex-latency.md)。

1. 在本机 Codex CLI 完成登录。运行 `npm run dev:codex`，检查终端打印的真实程序路径。程序不在 PATH 时用 `npm run dev:codex -- --codex-path /绝对路径/codex`。使用 pnpm 时可直接在脚本名后传选项。
2. 进入聊天页。链接的片段是一次性兑换码，5 分钟内有效。只可在绑定的回环源兑换。网页把码从地址栏移除，当前标签页保留短期会话。不要分享终端链接、终端全屏截图或 Inspector 地址。
3. 可先点「检查 Codex 接入」。这会启动握手并尝试确认登录状态，不发送任务。`--doctor` 只检查程序与配置，不握手也不验证账号。
4. 输入「只回复 OK，不读取或修改文件」，按 Enter，核对工作区、Agent 和将要发送的内容，再点「批准执行」。同一任务的回复可见并进入完成状态，才算真实链路通过。账号限制、用量与供应商可用性以这次执行为准。
5. 本机程序读自己的默认登录环境。Rundo 不替它提取、复制或同步凭据，不把当前 Shell 的 API Key 和自定义 `CODEX_HOME` 透传给执行进程。桌面登录能否由所选 CLI 使用需分别验证。工作区是起始目录，文件和网络权限仍受本机 Agent 的配置约束。

### 选择规则

- 命令行优先。`--select` 是交互菜单。`--driver=registered` 显式加载已有私有配置。`--auto` 兼容旧顺序，先查已有登记，缺失时再用 Codex ACP。损坏登记不能自动切换到其他执行体。
- `RUNDO_DEV_DRIVER`、`RUNDO_DEV_ADAPTER`、`RUNDO_DEV_CODEX_PATH` 只影响本地开发。遇到冲突或无效路径就停止。系统 `CODEX_PATH` 本身不会改变 Rundo 的选择。
- `dev:codex` 按 PATH 选择本机命令，跳过包管理器插入的项目级 `node_modules` 目录。macOS 还可发现两处已知桌面安装路径。标准应用目录的例外仅针对通过签名、发布者、文件身份和权限校验的官方原生程序。Homebrew 等路径若有组写权限，请选可信的独立安装路径，无需修改共享目录权限。
- `--driver=codex` 让适配器选择自身默认程序。官方安装默认使用它依赖的 Codex。`pnpm dev --login-status` 和 `pnpm dev --login` 仅针对这个版本。使用本机程序时请用所选程序本身的 `login status` 或 `login`。
- 显式 `--adapter /绝对路径/入口.js` 优先于已安装的项目适配器。自定义适配器是否遵循 `CODEX_PATH` 由该程序决定。`--driver=custom --adapter /绝对路径/程序` 接入通用 ACP，`--driver=qoder` 会添加 `--acp`。`--guide` 仅显示静态接入指南。
- `--chat-model=本机模型:标签` 是显式的[独立文本模型聊天](local-model-chat.md)。未指明执行端时，配合临时 Codex ACP 运行。合成预览不调用真实模型。

## 修改与调试

- 临时模式下，改 Web 样式会直接更新。脚本或页面结构变化时，未操作的页面自动刷新。已有输入、交互或需要确认的界面会提示手动刷新，先自行保存未发送草稿。编译失败保留上一版界面，修复保存后重试。此功能只在开发进程启用。
- 服务端源码变化时，先等待执行进入可安全重启状态。保留当前临时账本，旧标签页凭证失效。在终端按 `o` 重开或 `l` 只取新链接。按 `d` 配对或断开桌面，`a` 选择执行端，`r` 确认后重置临时目录，`q` 退出。切换和重置不会清理既有登记。
- 调试时从终端读取随机 Inspector 端口，可用 Chrome DevTools 或 VS Code 附加。调试端口只支持临时合成预览，开启时不能通过菜单切换到真实执行端。脚本和配置文件本身的变更请手动重启。

### 手动安装 ACP 适配器

开发默认路径不需要手动安装。如果在旧版开发启动器或独立验收命令中遇到「未找到可信的 pnpm 入口」，优先更新项目并执行 `pnpm install --frozen-lockfile`，不必重装 pnpm。若要单独管理适配器，可把官方包装到一个新的用户目录，不用 `sudo`，也不改 Homebrew 权限：

```sh
ACP_DIR="$(mktemp -d "$HOME/.rundo-codex-acp.XXXXXX")" &&
npm install --prefix "$ACP_DIR" --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org/ @agentclientprotocol/codex-acp@2.13.0 &&
pnpm dev --driver=codex --adapter "$ACP_DIR/node_modules/@agentclientprotocol/codex-acp/dist/index.js"
```

这里 `npm` 只用于手动安装适配器，不改项目依赖或全局 PATH。之后复用同一个 `--adapter` 路径，不用重复安装。若设置过 `RUNDO_DEV_CODEX_PATH`，先取消它，才能用适配器自带的 Codex 验收网页流程。


更多设计依据见[开发与安装的取舍](rundo-rebuild/09-developer.md)。

# Rundo 桌面入口

[主方案](../../docs/rundo-rebuild/README.md) · [插件元数据](plugins/rundo/plugin.json) · [MCP 入口](src/index.mjs) · [连接边界](../../apps/server/src/terminal/desktop.ts)

这是一个独立、本地的 stdio MCP App。宿主支持 [OpenAI Plugin Extensions](https://developers.openai.com/plugins/build/extensions) 时，`global` 入口用于左侧全屏页，`thread` 入口用于会话侧面板。两个入口都只加载 Rundo 的界面。设置支持开关“自动刷新活动”和“显示起草建议”。实际位置以及是否展示取决于宿主对[入口和设置规范](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#mcp-app-entrypoints)的支持。插件无法修改 Dot、访问其历史或强制固定到特定位置。

## 在本机试用

1. 已安装[本机包](../../apps/cli/INSTALL.md)时运行 `rundo`。开发时可在仓库根目录运行 `npm run dev:setup` 首次安装，或 `pnpm dev` 打开临时合成预览。`pnpm dev:codex` 选择本机 Codex。已登记的 SQLite 工作区可用 `pnpm dev --driver=registered`，该模式可能恢复已有可执行任务。
2. 在交互终端按 `d`，获取 12 位一次性码。只在本机 Rundo 插件的“未连接”弹窗输入，避免粘贴到模型对话。配对成功后可以查看本机活动。0.2.0 起可直接点一行，在浏览器中打开对应 Web 任务。不会把草稿带进该任务，也不会自动批准或发送。
3. 在 Rundo 桌面页写下草稿。点击打开后，浏览器进入本机 Web IM，草稿可以重新编辑。核对执行体、固定的模型和将发送的完整内容。按 Enter 或点发送箭头。用法和状态查询由网页直接回答，普通请求先保存为待批工作，点击「批准执行」才会启动。配对本身、填写草稿和查看活动均不提交任务。
4. 关闭连接时在插件点断开，或在终端再按 `d`。按 `q` 退出本机服务。`o` 可直接打开同一个本机 Web IM，适用于宿主没有显示扩展界面的情况。

已用锁文件安装依赖后，也可以在仓库根目录运行 `node scripts/dev.mjs --driver=fake`，直接进入相同的开发服务。在不能自动切换 pnpm 原生版本的 Intel Mac 上，这条命令可省去启动时的版本切换。

0.2.1 提高了输入提示文字的对比度。新增的无障碍检查在本地测试进程运行，插件包没有新增依赖、工具或权限。

## 数据边界

- 默认不连接 Rundo、不读项目文件或历史对话。只读取插件自身的静态资源和可选偏好。偏好是 `~/.rundo-desktop/view-preferences-v1.json` 中的两个布尔值。草稿、配对码和状态不写入该文件。
- 配对需要同一系统用户的私有目录和 Unix 域套接字。一次性码有效 2 分钟，最多 5 次失败尝试。一个连接只绑定一个页面，最长 30 分钟。当前支持 macOS 和 Linux 上的交互式本机开发入口。既有生产监听器不会自动暴露桌面通道。
- 活动只含当前所有者、当前工作区最多 40 个 Web 根任务的 8 位短编号、执行状态、停止标记、待处理类别和随机行标记。标记按配对隔离，仅可用于导航，启动浏览器和兑换时都复核工作区与列表成员。不会通过短编号匹配任务。旧终端仍可显示只读列表。默认仅在已配对、页面可见时每 10 秒刷新。没有消息正文、文件名、完整任务 ID、登录令牌、原始工具数据或模型思考内容。
- “打开”只由控制终端启动本机浏览器。浏览器获得与终端常规链接分开的单次授权，5 分钟内有效，URL 中不放草稿或任务编号。断开插件会撤销尚未兑换的桌面链接。已经登录的浏览器会话独立有效，最长 8 小时，重启开发服务会使其失效。断开网页仅清除当前标签页的会话状态。退出前注意自行核对在途任务。
- 这里的工具只向应用开放。插件没有审批、执行、发送消息、读取其他会话或扩大权限的接口。不要把本机插件视为针对同一系统用户下恶意程序的沙箱。

## 从源码构建与安装

已安装时可先用最后一条命令核对状态，无需重复添加。此目录有独立锁文件，Rundo 的根依赖安装不会自动安装桌面插件。

```bash
cd integrations/codex
pnpm install --frozen-lockfile
pnpm build
pnpm test
codex plugin marketplace add "$PWD" --json
codex plugin add rundo@rundo-desktop --json
codex plugin list --marketplace rundo-desktop --json
```

市场声明位于 [marketplace.json](.agents/plugins/marketplace.json)。`plugins/rundo` 是单个可分发插件。构建生成 `index.mjs`、`view.html` 和依赖声明。桌面环境找不到 `node` 时，可在自己管理的本地市场副本的 `mcp.json` 使用经核对的 Node 可执行文件绝对路径，再按宿主支持的安装流程更新。不要编辑宿主缓存或读取其他插件的数据。

## 验证和卸载

在仓库根目录执行以下验证。浏览器用一份独立安装的 Playwright Core 和可启用沙箱的 Chrome。`RUNDO_PLUGIN_PROOF_ROOT` 可选，指定已安装插件的绝对目录，省略时测试当前构建。配对测试使用临时 HOME、独立终端和合成工作区。

```bash
node integrations/codex/tests/paired-runtime.mjs
node integrations/codex/tests/paired-runtime.mjs --node
RUNDO_BROWSER_TOOL=/absolute/playwright-project \
RUNDO_BROWSER_EXECUTABLE=/absolute/chrome \
RUNDO_BROWSER_PROOFS=/absolute/output \
node integrations/codex/tests/view-browser.mjs
RUNDO_BROWSER_TOOL=/absolute/playwright-project \
RUNDO_BROWSER_EXECUTABLE=/absolute/chrome \
RUNDO_BROWSER_PROOFS=/absolute/output \
node integrations/codex/tests/handoff-browser.mjs
```

`view-browser.mjs` 通过隔离宿主加载真实 MCP 资源，检查深浅色、四种宽度、默认离线、草稿、活动和断开。`handoff-browser.mjs` 将桌面打开请求交给隔离浏览器，验证首次草稿编辑、独立批准、模拟 ACP 收到准确的文字、仅回传状态和导航标记、点击任务不会批准、未兑换链接撤销和重载时不重复发送。两个测试都不能证明某个 Codex 客户端已渲染原生侧栏。CLI 安装状态、协议可用和原生可见性应分别记录。

卸载前先断开配对。以下两条命令仅适用于本扩展使用的独立市场。不会删除 Rundo 的工作区或数据。

```bash
codex plugin remove rundo@rundo-desktop
codex plugin marketplace remove rundo-desktop
```

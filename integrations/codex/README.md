# Rundo 桌面入口

[主方案](../../docs/rundo-rebuild/README.md) · [插件元数据](plugins/rundo/plugin.json) · [MCP 入口](src/index.mjs) · [连接边界](../../apps/server/src/terminal/desktop.ts)

这是一个独立、本地的 stdio MCP App。宿主支持 [OpenAI Plugin Extensions](https://developers.openai.com/plugins/build/extensions) 时，`global` 入口用于左侧全屏页，`thread` 入口用于会话侧面板。两个入口都只加载 Rundo 的界面。设置支持开关“自动刷新活动”和“显示起草建议”。实际位置以及是否展示取决于宿主对[入口和设置规范](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#mcp-app-entrypoints)的支持。插件无法修改 Dot、访问其历史或强制固定到特定位置。

## 在本机验证 0.4.1

聊天采用宿主的浅色、深色和字体主题。消息和回复在同一列，点击「发消息给 Rundo」打开输入面板，任务活动从页头打开。在 Codex 全屏中，底部原生输入仍由宿主管理，不会转发给 Rundo；插件用宿主提供的遮挡区域避让；配对、审批和 Web IM 备用入口的行为不变。Enter 发送，Shift+Enter 换行，中文输入法确认候选时不发送。

1. 先按下面命令构建、安装本机插件。已安装旧版时，先从本机市场移除旧安装（不是移除市场），再安装新版，并完全退出后重新打开 Codex 桌面端。
2. **先验证宿主入口**：进入 Codex 模式，不发送消息，找左侧「Rundo」。点开应在原窗口显示 Rundo。如果插件列表显示 0.4.1，但左侧没有入口，请再检查会话侧面板；两个位置都不显示时，不判定为原生 UI 验收通过。若要定位是发现、挂载还是导航问题，请用同一桌面版本分别检查插件详情、同窗挂载和左栏显示；可用 OpenAI 的 [Bits & Bolts 本地 stdio 示例](https://github.com/openai/mcp-extensions/tree/main/plugins/bits-and-bolts) 作对照。CLI 安装成功、MCP 资源可读都不是侧栏可见性的证据。
3. **先测不调用真实 Agent 的流程**：在仓库根目录运行 `pnpm dev --driver=fake`，打开 Codex 的 Rundo 界面。首次核对插件和 Rundo 终端显示的同一段指纹，在终端按 `t` 信任，不用输入配对码。关闭再打开插件页面，应在该运行端自动连接。随后点击「发送」和独立的「批准执行」，确认回复在同一窗口出现。
4. 换成真实 Codex 时，退出 Fake 服务，再在根目录运行 `pnpm dev:codex`。临时工作区与已登记工作区的信任独立，新工作区要确认一次。测试文本用「只回复 OK，不读取或修改文件」。看到插件内的 Agent 回复才算通过真实链路。首次若还没安装 Rundo 的根依赖，先运行 `npm run dev:setup` 并退出它打开的临时预览。
5. 在终端按 `x` 可撤销当前工作区的信任并断开；插件内「断开连接」只关闭连接，不撤销长期信任。多实例、旧版或自动发现不可用时，终端按 `d`，在插件里选择「改用一次性配对码」。不要把配对码贴到普通 Codex 对话。按 `q` 退出开发服务前请先核对在途任务。

## 数据边界

- 自动发现与配对只用当前系统用户的私有 Unix 套接字，没有新增 HTTP 入口或向插件发放所有者令牌。首次信任前没有任务访问权限。插件用每次安装位置的独立 Ed25519 密钥签署随机挑战；Rundo 只保存确认过的公钥指纹，并绑定当前所有者、工作区与执行登记。更换插件安装位置、临时工作区被重建或执行登记变更，都可能要重新确认；已有其他安装的信任时先按 `x` 撤销。
- 每条连接只绑定一个插件页面，最长 30 分钟；自动连接仍使用短时、单次的会话授予。旧版或多实例可使用原手动配对。此功能不防拥有同一系统账户文件权限的恶意程序，不会复用 Codex 登录凭据。
- 每条消息复用 Rundo 现有任务账本、默认 Agent 和执行批准。此版只显示本次配对创建的任务及其回复，不读取既有会话，也不把上一条独立任务的内容注入下一条。页面关闭或重新配对不重放消息；现有任务可在 Web IM 查找。插件未接入文件、命令、完全访问、停止或附加操作权限，也不会代替用户授权。
- 如果服务器应用了需要另行核对的规则、原登记不可用，或提交/审批回执不确定，不自动重试。到 Web IM 检查原任务。断开不取消已批准的工作；退出临时开发运行端和单纯断开插件不同。
- 活动列表最多显示 40 个任务的短编号、状态和导航标记，不含正文或工具数据。一次最多 20 条桌面消息，每条最多 6,000 字节；较长输出会按块分段送回页面，已有账本保留上限仍适用。插件没有持久化对话内容。

## 从源码构建与安装

已安装时可先用最后一条命令核对状态，无需重复添加。此目录有独立锁文件，Rundo 的根依赖安装不会自动安装桌面插件。

```bash
cd integrations/codex
pnpm install --frozen-lockfile
pnpm build
pnpm test
# 已添加 rundo-desktop 本机市场则跳过下一行
codex plugin marketplace add "$PWD" --json
# 仅升级已有安装时，先运行 codex plugin remove rundo@rundo-desktop
codex plugin add rundo@rundo-desktop --json
codex plugin list --marketplace rundo-desktop --json
```

市场声明位于 [marketplace.json](.agents/plugins/marketplace.json)。`plugins/rundo` 是单个可分发插件。构建生成 `index.mjs`、`view.html` 和依赖声明。桌面环境找不到 `node` 时，可在自己管理的本地市场副本的 `mcp.json` 使用经核对的 Node 可执行文件绝对路径，再按宿主支持的安装流程更新。不要编辑宿主缓存或读取其他插件的数据。

## 验证和卸载

在仓库根目录执行以下验证。浏览器用一份独立安装的 Playwright Core 和可启用沙箱的 Chrome。`RUNDO_PLUGIN_PROOF_ROOT` 可选，指定已安装插件的绝对目录，省略时测试当前构建。配对测试使用临时 HOME、独立终端和合成工作区。

```bash
node integrations/codex/tests/paired-runtime.mjs
node integrations/codex/tests/paired-runtime.mjs --node
node integrations/codex/tests/paired-runtime.mjs --auto
RUNDO_BROWSER_TOOL=/absolute/playwright-project \
RUNDO_BROWSER_EXECUTABLE=/absolute/chrome \
RUNDO_BROWSER_PROOFS=/absolute/output \
node integrations/codex/tests/view-browser.mjs
RUNDO_BROWSER_TOOL=/absolute/playwright-project \
RUNDO_BROWSER_EXECUTABLE=/absolute/chrome \
RUNDO_BROWSER_PROOFS=/absolute/output \
node integrations/codex/tests/handoff-browser.mjs
RUNDO_BROWSER_TOOL=/absolute/playwright-project \
RUNDO_BROWSER_EXECUTABLE=/absolute/chrome \
node integrations/codex/tests/chat-browser.mjs
```

`view-browser.mjs` 通过隔离宿主加载真实 MCP 资源，检查深浅色、四种宽度、默认离线、草稿、活动和断开。`handoff-browser.mjs` 将桌面打开请求交给隔离浏览器，验证首次草稿编辑、独立批准、模拟 ACP 收到准确的文字、仅回传状态和导航标记、点击任务不会批准、未兑换链接撤销和重载时不重复发送。`chat-browser.mjs` 验证插件内发消息、独立审批、收回复，不打开浏览器、不读取其他任务。网络隔离环境可加 `--in-process`，此模式替换套接字传输，仅验证界面、任务账本和合成 Agent，不等同 IPC 验收；加 `--auto` 可验证首次信任提示和重新打开后免输码。以上测试都不能证明某个 Codex 客户端已渲染原生侧栏。CLI 安装状态、协议可用和原生可见性应分别记录。

卸载前先断开配对。以下两条命令仅适用于本扩展使用的独立市场。不会删除 Rundo 的工作区或数据。

```bash
codex plugin remove rundo@rundo-desktop
codex plugin marketplace remove rundo-desktop
```

## 本地预览：Codex 原生输入框与 WebMCP

此改动只作用于 **左侧全局 Rundo 首页**。先用现有流程配对。在支持 WebMCP 的全屏宿主中，在原生输入框明确说「交给 Rundo 审查当前改动，先不要修改代码」。Rundo 显示模型实际提议的文字；它可能不是用户输入的逐字转发。核对后点「确认交办」，看到执行端及「已接单，等待批准」再点「批准执行」。不提 Rundo 的普通消息不应调用委派工具；即使宿主误调用，也只能放入待核对草稿，不能创建任务。

- 默认不显示 Rundo 的第二输入框或快捷起草。宿主不支持 WebMCP、页面未配对或视图不是全屏时，可主动「切换手动输入」。会话内的 Rundo 活动页维持原路径。
- 草稿只保留在当前配对首页的内存。停用、隐藏、断开或销毁撤销页面工具并清掉草稿。即使旧回调被宿主缓存，也不能再放入草稿。当前公开 WebMCP 接口没有可靠的原生 Codex 聊天来源凭据，**工具本身永远不入账**。
- 页面确认后复用现有桌面任务与审批。回执未知只查原引用，不重送。Worker 由现有运行端执行，结果由本页按任务归属读取，Codex 原生回合不轮询 Worker，也不会自动追加最终助手回复。

### 本地验收记录

先用隔离工作区与 `pnpm dev --driver=fake`，在真实 Codex 桌面安装当前源码构建的插件，确认顶部是全局首页。不要为测试改变实际文件，先用合成 Worker 再决定是否换真实 Agent。

| 用例 | 应记录的实际结果 |
| --- | --- |
| 明确委派：「交给 Rundo 审查当前改动，先不要修改代码」 | 原始输入、页面草稿文字、是否真正入账；分别记录原生发送至草稿、点击确认至待批回执、批准至完成的耗时。 |
| 泛指任务：「帮我审查当前改动」 | 是否调用页面工具、草稿是否出现、是否产生 Rundo 任务。未获得回执不称已交办。 |
| 普通 Codex 会话或其他插件 | 不得出现 Rundo 草稿或创建 Rundo 任务。分别在新建与原已打开的会话测试，选中入口不等于工具可调用。 |
| A 执行期间交办 B，B 先完成 | 批准前不启动；两张卡分别回显 A/B；原生 Codex 对话仍可继续。 |
| 切页、工作区切换、旧回调、断开 | 不得误建任务。恢复后只核对原回执，不重发未知任务。 |
| 无 WebMCP / 手动模式 | 原生委派明确不可用，用户主动切回手动输入；其他会话的活动面板不注册该工具。 |

云端可用现有 Chromium 路径和 Playwright，运行 `node integrations/codex/tests/webmcp-chromium.mjs` 验证**真实 Chromium API**，并用 `node integrations/codex/tests/chat-browser.mjs --in-process --webmcp` 验证**模拟 Codex 宿主与合成 Worker**。两者都不能替代原生 Codex 真机验收。

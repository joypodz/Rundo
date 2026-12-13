# 原生 Agent 登录态检查

交互式 `rundo init` 与 `rundo agent auth codex`／`rundo agent auth claude-code` 可调用 [Codex 的原生状态命令](https://developers.openai.com/codex/cli/reference) 或 [Claude Code 的原生状态命令](https://code.claude.com/docs/en/cli-reference)。这只反映原生 CLI 对其默认本地配置的报告，并不证明 ACP 适配器已获授权、账号仍可联网或有可用额度。检查不会运行登录命令、接受自定义启动指令、传入当前进程的 API Key，也不会返回子进程输出、账号或路径。非交互 `rundo init` 和 `agent plan` 仍只初始化或离线探测。

Qoder 当前只提供[交互式状态检查](https://docs.qoder.com/cli/authentication)，不会为了探测启动交互会话或读取令牌。Windows 尚未验证检测时的可执行文件权限边界，暂不支持无交互探测。

真实 Web 任务不会代替用户发起登录。部分适配器即使已登录也会在握手里公布登录方式；公布方式不等于尚未登录。Codex ACP 可能先从缓存返回 `unknown`，再异步发送 `auth/status_update`。诊断和已批准任务在同一次本机 ACP 连接接收该更新；如果状态响应为 `unknown`，已固定程序的 Codex 连接最多额外等待 8 秒，其他适配器最多 2.5 秒，均受原调用期限约束。只有确认已认证或无需认证才继续。未登录、仍然未知或检查报错时不会发送任务文本。未提供状态的旧适配器只有在不声明任何登录方式时才沿用无认证执行路径。

首次发送和接收回执共用 30 秒协议期限。已有本机登记且原文发送许可尚未用掉时，握手、登录检查、建会话和确认标题失败有各自的固定提示。在原文许可已用掉后，缺少回执会保留「待核对」，不要重发。详见[回执与发送权限](rundo-rebuild/10-send-review.md)。

已批准的普通或固定模型任务，如果同一进程明确返回 `auth/status: unauthenticated`，或在 `session/new` 返回 ACP 的 `auth_required`（`-32000`），会在任务详情提示“未发送任务提示”，不切换 Agent、不重试。请在登记该 Agent 的设备上自行登录，再提交并批准新任务。适配器未公布状态、超时、普通 HTTP 401/402/429 或提示已发出后的错误，都不会被当作这个登录结论；此提示也不表示账号欠费。使用独占 Git 工作树时，原有的未确认执行锁仍须按工作树恢复流程核对，不会因识别到登录问题而自动解锁。

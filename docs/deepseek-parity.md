# Rundo MVP：以 DeepSeek SuperAgent 为功能基线

对照的是 [DeepSeek 研究原型](https://github.com/deepseek-ai/dsh-superagent-prototype)，不是官方商用品的承诺。日期：2026-12-07。状态按实际验收写，不把接口存在或协议替身算成真实服务已经接通。

| 原型能力 | Rundo 对应与状态 | 验收条件 |
|---|---|---|
| Source：GitHub／飞书触发和原线程交付 | Web Channel 实现，真实 HTTP／Worker 已验收；外部接单与回执协议替身已测，GitHub/飞书尚未实接 | 两条并发入站，重发不重复，完成回到原线程；外部 Channel 另用真实平台验证 |
| Trigger／Eval／Decision：来源规则、授权、分流 | Web 显式下单、事件去重、队列限流；Mock 审批（含 15 分钟到期、拒绝迟到批准、终态通知）与会话隔离；模型评估和定时/事件触发未做 | 误路由不得接管任务，拒绝、到期、重复审批可审计；外部事件来源使用单独授权 |
| Ticket／Assignment：后台任务、独立目录、取消、恢复 | SQLite 任务与租约、独立工作目录、取消、显式重试；进程重启验收通过，失联租约进待核对；原 Agent 会话续跑未做 | 重启不能重发，真实补丁可应用；续跑必须对应已验证会话，不盲目重跑 |
| 主会话路由、原线程跟进、安静汇报 | Web 接单即时返回，Worker 持久通知；按任务 ID 取消、重试或跟进；跟进去重、重启后可查，迟到未处理有明确状态；仅 Mock 读取，真实 Agent 接力未做 | 工作进行时仍可发新请求；明确目标任务的后续正确路由，取消不重开，结束竞态不丢；通知只包含结果、需要决定和异常 |
| 执行器和交付 | DeepSeek 绑定 DeepSeek Harness；Rundo 独立接本地 Codex CLI / App Server、Qoder ACP，替身通过；真实云测试环境未通过 | 在同机进程模式分别通过真实双文件补丁端到端测试，不接供应商托管云端 Agent |
| 管理面板与可追溯记录 | 现有 Web 任务、状态、重试关系、通知；完整的触发/决策/运行历史、来源和策略管理面板未完成 | 任务从接单到交付可追溯，面板不泄露其它会话 |
| 外部交付／PR／通知 | Web 内回执已验收；外部原线程回执的去重、收件丢响应和重启租约已用替身验证；GitHub PR 与飞书真实回传未完成 | 不给 Worker 默认发布权，外部动作须有相应授权，结果可验证 |

主参考：[领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md) · [授权](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/002-authorization.md) · [执行](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md) · [面板](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/005-panel.md) · [架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md) · [来源和回执](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/008-cookbook.md)

接下来优先：完善可追溯事件记录、可用云测试机上的真实本地执行器及跟进、一个真实外部 Channel 及受控交付。首版不以重写通用 Agent 或托管云端 Agent 为目标。

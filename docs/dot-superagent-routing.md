# Rundo 的主会话怎样同时办几件事

2026-12-13 · 本机 Web IM、SQLite、本机 ACP v2 · [连发故障与原始指标](web-im-codex-latency.md) · [实际聊天操作](rundo-rebuild/08-chat.md)

2026-12-14 更新见[多渠道决策、代码实现和对照验证](personal-agent-channels.md)。下文保留此前 Web 连发问题的调研记录。

**建议用 Dot 的聊天与活动交互，用 DeepSeek 的工作单组织执行，再用 Rundo 的账本约束每次投递。** 用户只面对一个联系人。一件事可以持续很多轮，另一个任务可以并行进展。主界面先告诉用户收到了什么、交给了谁。有结果就原位显示，遇到需要用户决定的事再提醒。对正常完成的输出，额外调用一次主模型改写会增加等待，也可能丢失精确信息。

在本次故障中，六条消息都到了各自的 Codex 会话，只有两条在 Rundo 留下了可见结果和终态。独立运行时也有慢和无回复。优先级依次为回执正确、原线程可达、追问复用、冷启动成本。单纯把并发从八改成一，仍会遇到重连与归属缺失，还会让别的事情排在长任务之后。

## 用户应该看到什么

| 发送顺序 | 主聊天 | 后台 |
|---|---|---|
| 1　整理发票导出样表 | 显示受理和执行状态 | 批准后启动 A |
| 2　梳理登录改版清单 | 继续聊天，两件事在「活动」里各有状态 | 独立的 B 可先完成 |
| 3　发票导出再增加日期筛选 | 输入框显示「追加 · 整理发票导出样表」，可以改选。发送后原位核对 | 保存独立回执，单独批准，A 当前轮结束后追加。B 不接收这段文字 |
| 4　继续刚才的任务 | 有两个候选时要求选定。也可点早前消息旁的「继续这件事」 | 选定前没有网络写入，不按焦点或完成先后猜 |
| 5　A 已完成，再追问发票导出 | 先预览引用，正文可编辑，重新发送并审批 | 当前版本不会擅自重开旧进程。新请求使用用户看过的引用 |

几种身份要分开。**原会话**决定对谁可见。**工作单**回答“这件事是什么”。**执行会话和回合**决定实际的上下文和写者。**消息及回执**回答“这一条到了哪一步”。这版用本地 Web 任务充当存活期内的工作单，任务结束后仍保留记录。跨执行尝试、设备和重启的长期工作单是后续设计。

## DeepSeek 到底实现了什么

[公开仓库声明](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/README.md#L1-L9)说明它是从团队开发中整理出来的研究原型，目标是一个 GitHub 仓库和可选的飞书入口。公开代码经过改编，与内部版本和设计文章存在差异。下文将原型和底层 [DeepSeek Harness](https://www.deepseek.com/en/harness/) 分开核对。

### 决策与追问归属

1. [Engine.receive](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/engine.ts#L40-L48)用事务接收一次事件。[Intake](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/intake.ts#L19-L60)按事件 ID 去重，执行来源过滤，记录相关线程。它遍历订阅的工作单，按工单 ID 合并同一触发，不会因多个引用向同一工单送多次。仅用于补充上下文的订阅不拥有该追问。一个人的消息有条件地唤醒已结束的工作，主动停掉的工作受到保护。
2. [followupOwners](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts#L68-L88)把有明确归属的人类追问交给对应 Worker。Worker 认为超出职责时可以交还。等没有负责者才重新评估。[决策检查](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts#L139-L155)阻止主会话接管已有负责者的普通追问，停止操作例外。这能避免主会话和 Worker 重复执行。
3. [调度指引](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/dispatch.md#L1-L16)给主会话候选卡片、已投递对象、被显式引用的工作单和退回原因。明确请求可以新建、关联、停止或忽略。关联依据是引用、链接、来源消息、先前确认，或准确指向唯一改动。**原型也不鼓励仅凭主题相似就合并。** 这是模型操作指引，不能当成所有部署都能准确分类的证明。
4. [Eval](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts#L18-L84)按线程组织待评估事件。正在评估时新消息可留给下一批，评估送到后才开始计算期限，超时最多重新排两次。[调度循环](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts#L28-L65)在收件成功后主动唤醒，另有两秒周期检查。适合合并查询和候选评估。执行授权仍要逐条核对。

Rundo 的个人 Web 消息都来自 `web / runtime / direct`。如果照搬“凡是订阅该线程都收消息”，A 和 B 会同时读到下一句。这里让每条补充只指向一个目标，使用原任务和原批准编号验证。即便将来增加模型判断，也只给它候选建议权。

### 为什么长任务期间还能说话

| 层次 | 已核对的实现 | 对 Rundo 的启发 |
|---|---|---|
| 主会话 | [等待限制](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L63-L88)防止主会话长时间睡眠、持有命令或等作业。工作完成后以消息返回 | 先本地接单，查进度、列任务、请求取消不排在模型后面。新任务的含义不能靠一句“收到”假装已经理解 |
| Worker | [执行规范](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/003-execution.md#L25-L35)按工作单使用稳定的 `worker-<ticket>` 会话。该预设将超过 5 秒的前台命令转成后台作业。后台仍占执行槽 | 这个时间限制适用于工具等待，无法据此推算模型首字。后台有未收尾工作时不贸然放行冲突的写入 |
| 容量 | [WorkerSlots](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L166-L197)在异步准备前预留位置，人的追问唤醒可使用一个额外名额 | 给用户控制请求独立通道。保持 Rundo 的既有执行上限，现有句柄内的追加无需新建进程 |
| 输入 | [Harness Agent](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts#L168-L196)区分排下一轮的 `followup`、送下一步的 `steer` 和不主动唤醒的 `inject`。[Inbox.claim](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/inbox.ts#L195-L206)拿走全部下一步输入，在轮次边界额外取一个下一轮输入 | 用户追问、改变方向、静默上下文各有独立语义。下一步仍要等当前步骤允许，不保证能打断进行中的推理 |
| 恢复 | [提示接纳](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/commands.ts#L340-L436)按请求编号从会话记录找回接收事实。[原型投递](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts#L61-L85)检查已恢复历史和两个待处理队列，重查接收者，投递后刷新会话持久化 | 请求丢回包先查原编号。已经写向外部执行端、结果未知时，禁止猜测失败并重放 |
| 输出 | [Worker 报告](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts#L107-L128)把普通进展留在工作单，问题、阻塞、结果转交主会话。长摘要可按需回查。[回复规则](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/replies.ts#L27-L34)把确认和回答送往触发处，把结果送回工单发起会话。[发件箱](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/outbox.ts#L22-L53)将回执和待投递动作一起保存 | 入口即时确认、活动页持续更新、结果回原处。服务端完成、入队、渠道收到和人已读需要不同证据 |

### 公开实验能说明什么

设计文章第 7 节的[公开存档](https://threadnavigator.com/thread/2116857257245987236/)和[另一份转存](https://xrticles.com/article/exploring-super-agent-design-towards-a-more-autonomous-agent-system)给出了相同的主要数字。原始社交页面本次无法直读，这是文章转述，未在 DeepSeek 的内部系统复现。

- 每种方案各 5 轮，每轮约 300 条事件、约 20 项工作，用耗时工具模拟编码。从请求到结果，双层方案 P95 为 15.7 分钟，单会话加子代理的两组为 29.5、29.0 分钟。关掉追问直达后 P95 为 15.5 分钟，缓存读取从每轮 23.2M 增至 31.8M tokens。这组结果支持直达可以减少重复判断，无法据此宣称单条消息一定更快。
- 单测路由层时，真实模型做路由，Worker 使用模拟模型。负载从每分钟约 1 项决策升至 40 项，平均批次由 1.0 升到 2.8，每项决策分摊的推理耗时由 6.4 秒降到 1.6 秒。它衡量吞吐效率。**Rundo 不应该让用户等待一次这样的推理才能拿到收件回执。**

## Dot 有哪些更适合个人助手的设计

[OpenAI 的任务说明](https://learn.chatgpt.com/docs/dots/tasks-and-memory)明确区分两类能力。Dot 可以把工作交给并行的后台 Agent，也能建立用户可见的独立线程并追加指令。用户指定现有的本地 Codex 任务和变更时，可以在连接的原电脑上继续。更换首选电脑不会迁移原工作。[企业架构说明](https://learn.chatgpt.com/docs/enterprise/dots-security)把协调者、选取的上下文、委派任务和执行环境分层。[活动与控制](https://learn.chatgpt.com/docs/dots/controls)允许检查产物、回应审批、单独停止任务。暂停主任务不会终止全部委派。

**公开证据能看到产品行为和 Codex 终端的 Dot 客户端。** 所查版本没有公开云端如何识别同一件事、如何选择路由模型、是否维持热进程池、推理时延分位数，也无法由终端推断桌面应用逐行使用同一代码。下面各点固定到公开合并提交 `9290ff0e`，与本机执行测试使用的 CLI 版本分开看。

| 具体疑问 | 终端实现证据 | 可迁移的做法 |
|---|---|---|
| 发一条 IM 就会启动 Codex 吗 | [房间入口](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/mod.rs#L1-L3)把房间输入与编码线程分开。[传输对象](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/dot/transport.rs#L1-L5)为消息提供独立身份，[内容](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/dot/transport.rs#L181-L235)可以引用任务线程、父消息和请求 | 主会话可以回应轻量问题或记录追问，重活才启动执行器。聊天、任务、物理进程分别计数 |
| 两次相同输入和一次重试如何区分 | [发送队列](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/sending.rs#L1-L38)按房间保序。[接收核对](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/sending.rs#L131-L152)匹配本人和请求 ID。[真正发送前](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/sending.rs#L228-L285)检查回复目标、登记待发送状态并再核对账号 | 主页面先显示这条消息。重试使用原 ID，两次独立发送即使文字相同也有两个 ID。等待写入回执无需等待模型做完 |
| “继续它”如何少猜一次 | [回复链](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/replies.rs#L19-L38)优先使用根消息 ID，回溯父消息时限制步数。[目标检查](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/replies.rs#L119-L141)要求目标已确认且可回复 | 把明确回复放在语义判断之前。用户点「继续这件事」后固定目标。目标消失要保留输入，不能改投最近任务 |
| 推送比历史先到怎么办 | [实时读取](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/dot/live.rs#L1-L2)允许先显示完整消息。[检查点](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/dot/live.rs#L74-L86)绑定登录、房间和主题。[同步逻辑](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/sync.rs#L168-L193)依赖历史确定游标，[历史合并](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/history.rs#L259-L297)恢复有序展示 | 预览让用户早看见一段，只有确认记录推进游标。按各任务游标补缺，不能以最后一次推送覆盖整个主聊天 |
| 卡片信息迟到时怎么显示 | [任务关联](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/links.rs#L68-L115)按可访问的任务来源解析。合并的 [PR 66536](https://github.com/openai/codex/pull/66536)及[乱序回归](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/tui/src/app/dots/reader_tests.rs#L2382-L2615)覆盖晚到信息、相同文本和账号变化 | 主聊天按发送顺序保留位置，执行结果更新原消息。标签和权限重新核对，异步回包不抢焦点 |

另一个容易混淆的地方是原生 Codex 的 [`turn/steer`](https://learn.chatgpt.com/docs/app-server)。[协议类型](https://github.com/openai/codex/blob/9290ff0e340376325dc9ebee0a23f449fadaa91a/codex-rs/app-server-protocol/src/protocol/v2/turn.rs#L330-L365)要求提供预期的活动回合 ID。这属于执行器原生能力。Rundo 当前的通用 ACP「转向」会先请求取消，等明确取消和后台状态证明再发下一条。不能把这两种操作在界面上当成同一件事。

## 其他个人 Agent 的长处

| 来源 | 值得保留的区别 | 适用场景 |
|---|---|---|
| [OpenClaw 排队](https://docs.openclaw.ai/concepts/queue)与[转向](https://docs.openclaw.ai/concepts/queue-steering) | 同一会话内的输入处理与跨会话的并发额度分开。正在引导、等待下一轮、合并兼容输入要让用户看得出来 | 错误更正、连续短句、其他任务并行。Rundo 可合并状态读取，保留每条已批准内容的身份 |
| [Hermes 的异步委派](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/delegation.md) | 能接收后续消息的入口可先获得后台任务句柄，再收到结果。网关接纳完成事件并不证明用户看到了回复，跨重启仍需去重 | 断线补送、渠道排队、原会话暂不可用。通道没有可靠接收者时保留可核对状态 |
| [Claude Code 子代理](https://code.claude.com/docs/en/sub-agents) | 独立上下文、受限工具、向主会话回传所需结论。共享账户的用量额度仍然存在 | 并行查资料、分析大日志、只读检查。对同一工作目录的冲突写入仍需隔离 |

## 综合选择

判断标准是用户能否继续说话、能否正确延续同一件事、能否从回执丢失中恢复，以及本地成本。没有对各家线上服务做相同负载的测试，以下比较设计取舍。

| 方案 | 聊天可用性 | 追问归属与恢复 | 代价与结论 |
|---|---|---|---|
| 所有消息进一个长期模型会话 | 长推理或工具容易挡住后续输入 | 上文连续，多个目标和权限容易混杂 | 适合单线短问答，不作为全局执行方式 |
| 每句都建立新 Codex 任务 | 独立工作可并行 | 同一件事在不同轮次间会失去上下文，每次都要重新关联 | 保留给明确的新任务 |
| 完整采用 DeepSeek 原型的主模型和订阅 | 多来源协作、主动筛选、后台作业有优势 | 来源线程明确时很强。一个 Web 入口里需要另建工作标识 | 大量 GitHub、群聊和 CI 事件时值得借鉴。个人消息全部再过一次模型会增加等待 |
| 仅采用 Dot 外观 | 一个输入框和活动页容易理解 | 仍需解决写入、执行归属、重试、失联与交付 | 用于交互设计，不能独立解决本次故障 |
| **Rundo 分层方案** | 入站、状态、选择目标不等待 Worker 推理 | 明确目标走原工作，模糊时选择。结果按已确认的原始位置回送 | 本地运行无必需的新服务。长期恢复要等执行器提供可信的关联能力 |

## 这版 Rundo 走哪条路

```mermaid
flowchart LR
  IM[本机 Web 主聊天] --> P{当前输入}
  P -->|状态和帮助| L[本地回答]
  P -->|新工作| N[新任务受理与启动审批]
  P -->|明确追问| T[显示原目标和补充正文]
  P -->|多种可能| Q[选择目标或另起任务]
  Q --> T
  Q --> N
  T --> S[保存补充回执]
  S --> C{原任务已绑定有效执行句柄}
  C -->|仍在启动| W[限时保留 待核对]
  W --> C
  C -->|是| A[按本次内容单独批准]
  C -->|失效或取消| X[未发送或待核对]
  A -->|本轮结束且许可有效| E[原 Worker]
  N --> F[独立 Worker]
  E --> R[可见输出与持久游标]
  F --> R
  R -->|前台流或较早任务合并读取| IM
  L --> IM
```

1. **本地提出目标。** [输入判断](../apps/web/src/chat/send-plan.ts)优先处理本地问答、独立模型聊天和原请求核对。[目标提示](../apps/web/src/chat/work-plan.ts)只看当前话题候选里用户自己输入的内容，以工单号、明确指代、追问词和共有主题片段为线索。它不读取历史正文，也不调用远程模型。候选来自默认本机执行体、已批准的内联任务，排除指定模型、手动预填、待核对和历史详情。手动选中优先，出现补充候选会回到逐条确认，选择「另起新任务」可纠正。词面规则会漏掉同义表达，也会把相似词当成关联，未做线上语义准确率评测。
2. **回执和审批相互独立。** [入口](../apps/server/src/gateway/task-routes.ts)接收 `POST /v1/runtime/tasks/:id/chat-input`。客户端只提交原启动批准编号、随机请求编号和补充正文，不提供执行句柄、工作区或转向命令。[核心校验](../packages/core/src/routing/web-continuation.ts)与[事务存储](../packages/db/src/runtime/followups.ts)核验所有者、工作区、原始 Web 来源、直接根任务、登记和批准。每条补充最多 3,000 UTF-8 字节，单任务累计最多 32 个提议，实际可插入轮数另受执行端上限约束。
3. **复用仍在运行的会话。** 首轮已批准但未绑定时先存 `awaiting_run`，最长 60 秒，不具备执行权。关联到实际句柄后，重新生成摘要，进入 30 秒审批与发送窗口。已绑定的任务直接进入该窗口。「发送即批准」不覆盖追加。[执行循环](../packages/agent-drivers/src/node/acp-session.ts)在当前轮正常结束时领取排队补充，发出前再查许可。过期就跳过，仍可在原工作存活时重新提交核对。原任务先结束时，保留未发送状态。执行端回执不明时禁止自动再发。
4. **结果按消息原位返回。** [主聊天](../apps/web/src/chat/routed-inputs.ts)立即显示正在记录，收到服务端回执才显示已收到。丢回包先查原请求 ID。驱动在送交补充前封存上轮文字，收到插入回执后确定边界。账本把当前输出序号连到这条补充。支持该能力的本机读取端按需返回分段依据，前台 SSE、较早回复的合并读取和断流后的补页用同一套边界。无法区分轮次、存在游标缺口或混入未在当前聊天展示的手动补充时，保留任务整段输出，不猜哪一句来自哪次请求。只有用户可见的回答进入正文，供应商思考过程和原始工具数据不进入主会话。
5. **本地范围。** 当前实现用已有 SQLite 和进程内唤醒，不需要 Redis。页面保留最近 8 项及最多 8 项尚未读完的较早任务，最多 8 条较早工作共享一次增量读取。换话题或打开历史详情不会把后台消息抄入新的对话。刷新后通过「活动」主动核对。PostgreSQL、飞书、Slack、跨设备持久聊天没有启用这套自动建议。

### 本机验证

| 场景 | 结果与口径 |
|---|---|
| [本机浏览器](../tests/proofs/web-routing.mjs) | 1180 和 386 两种宽度，分别覆盖已运行和冷启动。两条独立任务和一条追加，交叉完成、丢一次补充 POST 回包、按原编号查询一次。每次 6 次写请求。补充走 A 原进程，B 独立，本地查询和草稿可继续，补充的首段在终态前显示。另测前台相同文字连续发两次、输入中原任务结束、提交后换话题，保留独立编号且不误启动 |
| [合成执行端](../tests/integration/chat-routing.test.ts) | 首轮和两条有独立审批的追问复用同一进程。验证换身份、跨工作区、过期、篡改、取消、额度、断连、游标补读。模拟 98 秒首轮，旧许可跳过，后来的有效输入可送达。[锁定的 Codex 适配器](../tests/integration/codex-burst.test.ts)连接合成 app-server，冷启动中收到的补充产生一次 `thread/start` 和两次 `turn/start`，未混入诊断或思考文字 |
| 本机原生 Codex CLI 0.177.3 与锁定的 ACP 2.13.0 | 另做 3 次隔离实验，每次 1 个新任务和 4 条提前批准的主聊天追加。3 次各收到 5 轮模拟服务响应，12/12 追加回执和 12 个分界均正确。首轮从创建到请求为 2,103、730、709 ms。上一轮模拟响应放行到下一条请求抵达为 55–88 ms，按最近秩计算 P50 为 58 ms。不含等待上一轮、真实网络和模型推理，用临时目录与回环服务，不使用实际账号 |
| [SQLite 等待成本](../tests/proofs/idle-writes.mjs) | 6 个活跃执行器，其中一个有已批准追加，2 秒内的行变更从优化前 127 次降到连续三次各 7 次。测量包含触发器，无浏览器轮询，不代表磁盘写入次数。[回拨测试](../tests/unit/runtime-followups.test.ts)验证其他会话先观察到过期时不会因时钟回退恢复许可 |

### 接下来最值得投入的三件事

1. **先做可信的跨重启核对。** 用最小持久映射保存逻辑工作单、原工作区和线程、执行登记版本、Provider 线程与回合、最后确认游标、回复归属和终态凭据。只有执行端能证明映射时才查询它。缺失时保持待核对，不用时间接近、正文相似或本机最新会话代替。接入真正的结果发件箱时，按工作单、消息、用途和版本去重，按原会话送达。跨通道故障用可重试投递和接收端去重处理。
2. **再做快速改变方向。** 先验证原生 Codex 是否在目标版本上支持可核对的 `turn/steer`、取消、重连和读取已完成回合。输入指向确切活动回合，旧回合关闭立即拒绝。另测按所有者、工作区、登记与权限隔离的有界常驻进程。只有降低冷启动且不放大故障范围时才开启。若共享进程无法独立安全停止任务，保留单任务进程。
3. **最后按数据验证语义路由。** 用脱敏合成集覆盖代词、错拼、长间隔、项目切换、两个同名主题和显式新任务。分别统计错误关联、遗漏追问、需要用户选择的比例，以及从回执到可见首段的 P50/P95。先在本地离线评估。只有纠正成本与等待时间同时降低，才让小模型参与候选排序。大表筛选、聚合与导出交给确定性查询或分块执行，主会话只传进度、摘要和产物引用。

[更完整的性能实验与命令](web-im-codex-latency.md)提供并发 1、2、4 个原生进程的对照、八条乱序回复、五万条历史下的查询和故障重现方法。

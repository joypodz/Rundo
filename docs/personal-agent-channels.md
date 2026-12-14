# 一个 Rundo，多处对话

2026-12-14 · [配置钉钉和原路回传](runtime-configuration.md#钉钉和原路回传) · [主会话](rundo-rebuild/11-main-session.md) · [Web 追问归属](dot-superagent-routing.md)

**一个助手，统一看待办，按原会话保留消息。** 所有者在 Web 和钉钉找的是同一个 Rundo。Web 有自己的对话和草稿。钉钉私聊、每个群、其他 IM 的原线程各自独立。回答发回任务发起处，切换页面、最近发言、完成先后都不改变收件人。

## 实际使用

假设你在网页让 Worker 梳理登录改版，随后从钉钉私聊交办对账，在产品群 @机器人 整理发票样表。可以按下面的方式工作。

| 你做的事 | Rundo 的回应 |
| --- | --- |
| 在网页输入「你好」「进度怎么样」或 `/status` | 直接使用本页已加载的 Web 任务状态和已连接渠道的待办计数。不会创建任务、读取 IM 原文或等待 Worker。 |
| 在钉钉私聊输入 `/status` | 只统计这段私聊的待确认和处理中的任务。在产品群 @机器人 查询时只统计该群。 |
| 群里有人闲聊，或其他成员 @机器人 | 默认忽略。只有登记的同一企业成员在允许的群里明确 @机器人，才接收文本。不会把旁听内容送入任何模型。 |
| 在网页问「钉钉有哪些待办？」或 `/inbox` | 即时向本机查询最新计数，不等待角标刷新，不发送问题正文。可继续输入下一条，点答复中的按钮打开「活动」。只接一个 IM 就显示它的名字。接入多个时可筛选。列表只显示来源、可选群别名、状态、时间和短编号。 |
| 在「活动」里点开群任务 | 右栏显示该任务的概览和回传范围。点「核对完整申请」后再决定是否批准。临时权限请求也出现在「待我处理」。网页原对话继续接收回复，草稿留在原处。 |
| 渠道回执不明确 | 在「待我处理」核对原渠道。执行完成、等待回传、渠道已受理和回传待核对分别展示。已受理不代表对方已读。点「收起提醒」可移出待办，在历史中可以恢复。两项操作只整理提醒，保留原回执，不补发消息。 |
| 产品群任务先完成 | 原群收到带任务编号的状态。网页不会突然跳到群消息。要看正文，在该任务内点「查看 Agent 回复」。 |
| 私聊任务随后完成 | 默认回状态。显式开启 `answer` 后，满足条件的短回复可回原私聊。不会广播到另一个 IM、群或网页主会话。 |
| 较早的网页任务最后完成 | 在原消息下更新。若新回复在屏幕外，点「新回复」回到它，不强制滚动，不把正文复制到会话末尾。 |

这里共享的是所有者和工作区内的任务视图。用户在各处说过的话、模型上下文、执行会话和批准凭证都有各自的范围。更换话题不会停止 Worker。刷新网页可从活动找回任务，页面不会主动恢复历史正文。已登记的工作区规则仍按原有授权处理。

## 为什么选这个方案

| 方案 | 优点 | 对个人和群聊的影响 | 决定 |
| --- | --- | --- | --- |
| 所有消息平铺进主会话 | 只有一处记录 | 切换设备后很容易把私聊内容引用到群里。群消息占用上下文，多个「继续」无法可靠归属 | 不采用 |
| 每个渠道、群和线程完全独立 | 可见范围直观 | 用户要来回找任务，容易错过权限请求，还要记得在哪一处启动了工作 | 用作内容隔离边界 |
| 同一个助手和活动列表，消息和回复绑定来源 | 待办集中、对话安静、并行完成可追溯 | 多看一个来源标记，主动打开才有正文 | **采用** |
| 经授权生成跨渠道的引用或摘要 | 更方便多人协作 | 需要选择片段、展示受众、检查过期和撤回，另行审批 | 留给后续明确授权。当前不会自动向另一处转述。 |

### 外部设计与取舍

- [OpenAI Meet dots](https://learn.chatgpt.com/docs/dots)把同一助手和各处消息分开。它允许有权限的相关上下文跨渠道使用。[任务与记忆](https://learn.chatgpt.com/docs/dots/tasks-and-memory)还区分并行工作、正在进行的对话和主动监控。Rundo 借鉴统一入口、活动与少打扰的提示，默认只跨渠道展示必要的状态和数量。接入群不启用后台监听任务。
- [OpenClaw 会话管理](https://docs.openclaw.ai/concepts/session)提供共用私聊和按账号、渠道、对方隔离的配置。[路由](https://docs.openclaw.ai/channels/channel-routing)由宿主决定回到哪个渠道，[群聊](https://docs.openclaw.ai/channels/groups)还能要求点名。Rundo 采用固定回程，并在入口丢弃没有明确点名的钉钉群消息。
- [Hermes 的会话键实现](https://github.com/NousResearch/hermes-agent/blob/main/gateway/session.py)区分群成员和线程的共享范围。多人共享一条线程不等于共享个人助手的授权。Rundo 先验证企业、所有者、群与消息，之后才允许创建任务。
- [Claude Code 子代理](https://code.claude.com/docs/en/sub-agents)把需要决定的工具请求带回前台，并保留请求者身份。Rundo 在统一活动里提示，点开后仍对照具体运行和待决定的那次请求。[Codex App Server](https://learn.chatgpt.com/docs/app-server)的 `turn/steer` 需要匹配当前轮次的 `expectedTurnId`。Rundo 现有 Web 补充、转向和新任务仍是不同操作，不会通过「最近活跃」替用户选目标。
- [Microsoft HAX 的打扰时机](https://www.microsoft.com/en-us/haxtoolkit/guideline/time-services-based-on-context/)提示应尊重用户正在做的事。正常进度在原位置更新，主入口突出待决定项。已读位置、正在输入的内容和文本选区优先。没有系统弹窗或重复的完成播报。

### DeepSeek SuperAgent 源码核对

对照的是本地 `dsh-superagent-prototype` 的 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4`。[仓库简介](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/README.md)说明其公开范围是单 GitHub 仓库和可选飞书接入。不能据此推断 DeepSeek 内部系统的性能和支持范围。

| 读到的实现 | 对 Rundo 的具体影响 |
| --- | --- |
| [intake.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/intake.ts#L19-L60) 与 [model.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts#L68-L88) 区分上下文订阅者、已有负责者和需要主会话评估的输入 | 用稳定任务 ID 区分工作。网页可对已有工作明确追加。钉钉普通新消息独立送审，`/status` 等完整短问走只读路径。不会按语义相似度把不同群的请求拼起来。 |
| [passes.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts#L27-L65) 与 [sessions.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L63-L88) 把调度、执行和等待分开 | 主会话在接单提交后立即可用。工具执行、可选的纯文本模型回答、外部渠道发送各自推进。慢模型不会占住新任务输入框。 |
| [notices.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts#L107-L128) 区分进展、阻塞和需要人的结果 | 正常过程保留在任务里。模型思考内容、原始工具数据、命令参数及供应商内部摘要都不构成渠道答复。 |
| [replies.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/replies.ts#L27-L34) 按目的选择回程。[outbox.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/outbox.ts#L22-L53) 持久化待发记录并处理顺序与重试 | 接单回执和终态回传分别留凭证。同一任务先接单后回结果。真正发送前要占用唯一记录。对方可能已收到时不自动重发，代价是少数投递需要人工核对。 |
| [role-models.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/role-models.ts) 允许按角色指定模型 | 主会话的确定性问题无需模型。长任务单独选执行体和推理预算。已有可见回复直接回传，省去额外的模型润色。 |

在独立临时目录用仓库的 Vitest 运行原型的 `core-engine.spec.ts`、`passes.spec.ts`、`stage.spec.ts`，共 148 项通过。只复制了这些用例所需的源码，没有接入 GitHub、飞书或模型服务，也没有修改参考仓库。这个对照验证了原型的状态和路由行为，不能用作两款产品的推理速度对比。

## 从接单到回传

1. **先认来源。** [钉钉接入](../packages/channels/src/ingress/dingtalk.ts)只解析已经通过应用凭证建立的 Stream 连接。其他渠道继续用各自的验签或密钥校验。钉钉用传输层 `headers.messageId` 回 ACK，用业务层 `msgId` 去重。同一消息不能一边被当成快捷问答，一边又创建任务。Web 不接受客户端自报 IM 收件人。
2. **记录任务和回复范围。** [SQLite](../packages/db/src/runtime/ledger.ts) 与 [PostgreSQL](../packages/db/src/runtime/postgres.ts) 在接单事务中保存任务、原会话、审批、投递策略。绑定覆盖所有者、工作区、登记版本、渠道身份与授权范围。路由摘要还覆盖原线程、业务消息、任务、审批编号和动作摘要，用于检测不匹配，不作为持有者凭证。更换密钥不改变身份。更换登记或接收范围后，先前的自动回传不会改投。
3. **执行和聊天可以重叠。** Web 的主输入框可继续查状态、写草稿或交办其他任务。本机纯文本模型一次只处理一问。问答与 Worker 之间没有隐式上下文转移。自动显示的任务输出只来自这个话题里已明确委派的工作。
4. **终态与运行编号配对。** 对于本机运行端，可信终态和匹配的运行编号都到达后，同一事务更新任务状态。两者可以乱序。没有终态证据时不会把沉默或断线写成成功。已提交的终态唤醒 Web 订阅和回传队列。Web 对当前任务保持单条流，对其他可见任务合并读游标。瞬时读失败按 80、250、1000 毫秒间隔尝试重接，继续失败时降级为任务详情查询。切话题、隐藏和断开都会停止旧订阅。
5. **只向原处投递。** [存储](../packages/db/src/runtime/origins.ts)在终态事务中更新待发索引。[核心规则](../packages/core/src/routing/origin-reply.ts)限制每个渠道每个队列最多两个并行发送，串行领取，单次唤醒最多处理八条。接单、结果、只读问答互不等待。同一任务有未过期的接单回执时，终态等它完成或过期。没有要求不同任务按提交顺序完成。
6. **区分完成和送达。** [服务端](../apps/server/src/gateway/origin-replies.ts)在发送前再次检查路由、审批、终态和当前配置。自动结果和手动状态争抢同一条持久记录。尚未领取的结果可以由后续轮询或原登记恢复。占用后崩溃、超时、目标校验失败或返回矛盾信息时，保留待核对状态，禁止自动重发。`sent` 只表示渠道 API 已受理。用户是否已读无法由这些接口证明。

**正文回传需要全部条件成立。** 私聊、接单时和发送时都允许 `answer`、批准精确匹配、已验证成功终态、没有已插入或归属不明的额外轮次、没有缺失或截断的输出。只取最后一条连续完整的可见助手消息，UTF-8 最多 1800 字节。超限、空内容、可疑的令牌或控制字符等均只回状态。不会截取前半段、拿工具事件或供应商摘要拼答案。模式识别只能减少明显的泄露风险，无法识别全部敏感信息。含保密数据的工作区应保持 `status`。群聊永远不自动发送正文、文件、差异或审批材料。

**持久性与扩展。** 默认 SQLite，无新增外部服务。PostgreSQL 复用同一策略。网页活动计数、列表和单任务详情分开鉴权。前台只订阅计数变化，单个长轮询最长约 8 秒。列表按登记和状态走索引，至多合并四个渠道的有限页，每页返回 40 项。历史游标按创建时间与任务编号排序。活动游标、通知和来源筛选都不产生新的任务权限。原有未登记回程的历史不会被批量补发。

## 我会怎样选模型

| 工作 | 选择 | 原因 |
| --- | --- | --- |
| 问候、进度、查看待办、帮助、接单、发送回执 | 确定性处理，零模型调用 | 延迟更稳定，模型也不能擅自批准或更换目的地 |
| 日常纯聊天 | 有显式登记时用[本机纯文本模型](local-model-chat.md)。默认不增加服务或下载模型 | 与执行权限分开。历史只含本页最近两轮同模型问答 |
| 日常执行和小改动 | 用户登记的 ACP 执行体，优先已有选择。对于支持下列档位的 Codex，简单问答可选 `low`，日常编码可将「新任务默认」设为 `medium` | 可以独立调整交互速度和实际执行预算 |
| 复杂架构、跨组件重构和疑难回归 | 用「＋ → 交办新任务」为这一件事选 `high`。更高档位只在有明确收益和预算时启用 | 长推理留给对应的 Worker，其他任务和主会话仍可用 |

本机在隔离的空白 HOME 和 CODEX_HOME 下，禁止联网，用已安装的 Codex CLI 0.177.4 执行 stdio 初始化和模型目录读取。三次初始化约 124、130、141 毫秒，包含读目录的总耗时约 128、132、143 毫秒。另查一次目录，返回 12 个可见选项，默认项为 `gpt-6.3-astra`、`low`。这是该安装包在该环境下报告的元数据。没有使用登录凭据、创建模型会话或测量真实推理速度。账号可用性、配额、最终可选项和实际延迟仍取决于登记的适配器与模型服务。没有写死模型、默默切换推理档位或打开快速付费模式。

## 本机验证记录

macOS x64，Node 26.15.0，pnpm 11.25.0，隔离的无头 Chrome 158。旧版基于 `892f9eb` 的独立副本，锁文件冻结安装。Rundo 运行实际 HTTP、Web 界面、文件 SQLite 和执行驱动。模型侧使用合成 stdio 对端，渠道网络用固定回环地址和 MSW 截获。不同指标不能相加成一条端到端时延。

| 指标 | 旧版 | 本次结果 | 统计口径 |
| --- | ---: | ---: | --- |
| Web 接单，Worker 忙 | 4.15 ms | 4.17 ms | 6 轮交替运行，每版每轮 125 次，预热 12 次。取各轮 p95 中位数 |
| Web 接单，执行器暂不可用 | 4.28 ms | 3.99 ms | 同上，两种情况均未发生超目标请求 |
| 八任务乱序结束，前七条回复可见 | 25.85 ms | 23.01 ms | 5 轮，共 35 个样本的 p95。以合成对端即将输出为起点 |
| 首个合并读取请求被丢弃 | 732.74 ms | 23.26 ms | 同上。只模拟丢失一次读取，不代表长时间断网。每轮仍是 8 次接单和 8 次批准 |
| Web 点击到可见回复 | 未作旧版对照 | 126 ms | 20 次合成立即回答的 p95，含本机执行器进程启动 |
| Worker 回答到原 IM 发送请求 | 旧版没有这条自动路径 | 14.90 ms | 3 轮共 24 个任务的 p95，Telegram 私聊夹具。每轮第一条发送一直阻塞到后七条到达 |
| 四渠道、5 万历史、24 项活跃任务 | 旧版无此独立面板 | 计数 0.14 ms，待办 0.48 ms，历史首页 2.47 ms | 文件 SQLite，预热 4 次后 24 次读取的 p95。查询没有修改行，也验证了第二页 |

正常接单基本持平。主要提升来自短暂断线后的游标重接，以及不需要等下一次轮询或另一条外发请求的结果路径。正常读取的新版本也观察到过 65 毫秒的单个较慢样本。浏览器、磁盘和机器负载会影响结果。没有测量钉钉公网往返、真实模型首字或多副本集群服务等级。

[跨来源往返测试](../tests/integration/origin-replies.test.ts)覆盖私聊、两个群、Web 草稿、跨任务审批拒绝、重启、绑定变化、暂停和不确定回执。[三渠道测试](../tests/integration/origin-adapters.test.ts)使用签名 Slack、加密签名飞书和 Telegram 密钥请求。[存储测试](../tests/integration/origin-store.test.ts)在 SQLite 与 PGlite 上核对事务、并发领取、改绑、分页与拒绝不完整答案。PGlite 不覆盖真正的 PostgreSQL 集群、网络分区或代理故障。

### 复现

在已安装锁定依赖的仓库根目录执行。浏览器脚本使用本地 `RUNDO_BROWSER_TOOL` 指向含 `node_modules/playwright-core` 的目录，`RUNDO_BROWSER_EXECUTABLE` 指向 Chromium 可执行文件。浏览器仅访问隔离的回环服务。

```sh
pnpm check
pnpm build
node tests/proofs/web-receipt-latency.ts --samples 125 --warmup 12
node tests/proofs/origin-latency.mjs --strict
node tests/proofs/origin-history.mjs --strict
node tests/proofs/web-burst.mjs --strict
node tests/proofs/web-stream-recovery.mjs
node tests/proofs/web-latency.mjs 20
pnpm exec vitest run tests/integration/origin-replies.test.ts tests/integration/tool-free-model-chat.test.ts
```

生产启用前先用隔离的企业测试应用核对钉钉权限、入站字段、私聊和群内消息实际到达情况，以及重新连接后平台的补送策略。当前不承诺离线期间平台一定补发消息，也不会为不明确的发送结果做第二次投递。

# Rundo 与 DeepSeek SuperAgent 功能对照

本地 Web 的最新改动见[追问归属、原位回复与 Dot 客户端对照](dot-superagent-routing.md)。下文保留此前版本的验收范围。

对照的是 [DeepSeek 公开研究原型](https://github.com/deepseek-ai/dsh-superagent-prototype#readme)，不是内部版本或文章中的所有设想。Rundo 当前的目标是让主会话继续接单，把执行交给后台；不要求复制 DeepSeek Harness 或一对一匹配内部数据模型。

## Master Spec 对照：生产路径、合成验收和真实账号分开记

当前证据基线为 [Rundo 2da90e2](https://github.com/joypodz/Rundo/commit/2da90e259791d2d4119396b3071f075b66d671cd)。下表中的「生产路径」指正式代码经合成输入验证，不表示接通过真实账号。总体缺口见 [交付检查表](v22-acceptance-checklist.md)。

| 用户能做什么 | DeepSeek 公开原型 | Rundo 当前证据 | 尚未证实 |
|---|---|---|---|
| 在后台执行时继续接单，断连后找回原任务 | [监督面板](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/005-panel.md)区分人工待办、运行状态和历史。 | [生产聊天页的合成浏览器验收](https://github.com/joypodz/Rundo/commit/ef9021d4f5f26c96df3f08b5dbcf8eed1caf7a26)：回执丢失后，同一已授权标签页可刷新并核对原任务，不自动重提。 | 不把回执当作执行结果；真实账号和主会话时延目标未验收。 |
| 补充要求时不丢消息，也不重复执行 | [执行规范](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/003-execution.md#L98-L116)把进入执行步骤与随后报告或结束作为处理证据；仅投递不代表已处理。 | [生产 ACP 合成回归](https://github.com/joypodz/Rundo/commit/4d2a56a7d153e7acd95068b310e683c6a35643d7)：排队补充遇限流时保持未确认，旧批准不能用于接班任务；接班须另行审批。 | 尚无跨 IM 原线程补充与终态结算并发的持久化验收；ACP 插入回执不表示 Worker 已考虑该消息。 |
| 从 IM 发起工作，在原线程收到结果 | 公开原型可接 GitHub 和飞书，并把结果带回原会话。 | [飞书合成验收](https://github.com/joypodz/Rundo/commit/ed4a0c3e4e97e1a79c90e80c6c6e32294750f5f2)：渠道确认新回复属于原线程后才记投递成功。 | 追加验收已有[飞书 SDK 的固定出站调用](../tests/integration/feishu-sdk-status.test.ts)、[400 ms 卡片合并](../tests/integration/feishu-live-card.test.ts)和[超 4000 字符时的登录下载链接](../tests/integration/feishu-result-file.test.ts)覆盖。仍缺真实飞书账号和自然语言跨 IM 合流验收。 |
| 选择本机 Agent | 原型与 DeepSeek Harness 集成；Rundo 把任务账本和执行协议分开。 | [Qoder 启动验收](https://github.com/joypodz/Rundo/commit/7d584f42e639a6949eaa3e67ad6098d679b14025)：统一开发入口附加 `--acp`；合成 UI 验证版本不符不会当作登录失败或静默降级。 | 固定版本实机隔离探测未收到握手；真实 Qoder 会话及真实账号上的模型/推理档位仍待验收；[本机直连 Web 选择](v22-acceptance-checklist.md#本机-acp-模型与推理选择)已有生产接线和合成覆盖。 |

### 下一项验收：结算边界上的同线程补充

使用可控时钟和合成飞书事件，在 Worker 终态写入前用屏障暂停；提交一条已通过签名与身份校验的原线程补充，再释放终态。分别核对渠道回执、持久化接单、ACP 插入、可归属的后续执行结果。Worker 原结果应保留；没有处理证据的补充应留待核对，而不是随任务完结，也不沿用旧批准自动交给接班 Worker。再覆盖重复投递、错误线程、结算后到达及重启恢复，SQLite 与 PostgreSQL 分别给出结果。**这是待实现、待验证的用例，不是现有功能。**

## V1.8 历史对照

| 用户能做什么 | DeepSeek 公开原型 | Rundo V1.8 历史证据与缺口 |
|---|---|---|
| 后台有任务时继续下单，先看到需要自己的事 | [监督面板](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/005-panel.md)先列需要人工处理的工作，再列健康度和历史。 | **云端 Chromium + Mock 已验证。** A 仍在运行、未取消也未改派时，B 已收到独立 ID 并单独等待审批。B 首次详情读取失败时仍保留接单 ID；按原 ID 重读未再次提交。耗时仅作测试诊断，未验收生产 SLA 或人工视觉。 |
| 从一条输入追溯到决策和结果 | [领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md)关联来源、触发、评估与任务。 | **Mock 的只读链路已验证。** Web 可核对来源类别、独立审批、原执行确认和已记录终态；状态更新或切换任务后须重新核对。不显示原消息或虚构决策理由，真实 Agent 的决策级追溯仍未验收。 |
| 追问、停止、恢复，不丢原任务 | 面板可看到续收的人类消息、交还原因、停止和针对投递失败的重试。 | **Mock 已验证。** 人类转向优先、取消等待执行确认、断线时核对原执行，不盲目重新派发；未验证真实执行端。 |
| 从 GitHub 或飞书下单，在原线程收到结果 | 原型 README 描述 GitHub 与可选飞书入口，以及在原会话回填结果。 | **没有真实渠道验收。** Web 主链路先行；飞书等渠道仅合成事件与回执，真实 GitHub／飞书接单和回复未完成。 |
| 选择由哪个 Agent 执行 | 面向单个代码库，作为 DeepSeek Harness 的扩展。 | **设计不同。** Rundo 的任务生命周期与 Agent 分离，目标是可替换的本地 Codex／Qoder；目前是协议和 Mock 验证，不是经过真实登录的执行。 |

## V1.8 历史云端 Web 验收用例

1. 启动隔离的 Web Mock 演练。使用仅包含合成数据的项目 A 和 B，不连接真实渠道或 Agent。
2. 保持 A 运行，点击「等待结果」，然后从同一工作台提交 B。核对 B 的接单发生在显式释放 A 之前。记录从提交到界面显示结果的时间，但不当作生产 SLA。确认 A 未被取消，且不显示 A 的上下文为 B 的上下文。
3. 刷新注意力收件箱。B 的审批在「需要核对」，A 在「后台进行中」。若 B 的详情读取失败，应显示已接单，并可用原任务 ID 重新读取，不再次提交。

[Web 控制器 Mock 回归](../tests/unit/contract/web-channel.test.ts)用固定的挂起流覆盖上述并行接单、审批分组和详情失败分支，不依赖固定任务时长。[实际云端 Chromium 验收](../scripts/web-browser-proof.ts)的 `--synthetic-overlap` 走相同页面，分别验证并行接单和首个详情读取失败。夹具用显式信号释放 A，不调整正常任务的运行时长。[V1.8 验收状态](v18-readiness.md)区分功能证据与待验收环境。

## V2.2 增量：区分接单与执行结果

设备部署者可为已固定本机审批的绑定显式开启 `observe: true`。所有者的只读查询分别返回最近命令回执和设备最后报告的运行或终态，不能用回执代替完成，也不修改云端任务。设备不转发任务文本、日志或凭据。没有观察时状态为空；最后联系时间不是在线证明。已撤销或到期的租约不可查询。

[云端回归](../tests/smoke/runtime-device-owner.test.ts)在真实运行端与合成 ACP 会话之间验证先观察运行、再释放终态并收到成功；[数据库回归](../packages/db/test/postgres-runtime.test.ts)验证失败状态、幂等重投和跨所有者隔离。Web 工作台可从「端云设备与 IM」手动查询当前任务的设备回执和最后报告状态；[浏览器验收](../scripts/proof-device-status-browser.ts)验证回执不等于结果，并验证撤销后无法读取。自动刷新、复连后恢复观察与真实跨网络验收仍未完成。

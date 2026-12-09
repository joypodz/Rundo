# Rundo 与 DeepSeek SuperAgent 功能对照

对照的是 [DeepSeek 公开研究原型](https://github.com/deepseek-ai/dsh-superagent-prototype#readme)，不是内部版本或文章中的所有设想。Rundo 当前的目标是让主会话继续接单，把执行交给后台；不要求复制 DeepSeek Harness 或一对一匹配内部数据模型。

| 用户能做什么 | DeepSeek 公开原型 | Rundo V1.8 的证据与缺口 |
|---|---|---|
| 后台有任务时继续下单，先看到需要自己的事 | [监督面板](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/005-panel.md)先列需要人工处理的工作，再列健康度和历史。 | **云端 Chromium + Mock 已验证。** A 仍在运行、未取消也未改派时，B 已收到独立 ID 并单独等待审批。B 首次详情读取失败时仍保留接单 ID；按原 ID 重读未再次提交。耗时仅作测试诊断，未验收生产 SLA 或人工视觉。 |
| 从一条输入追溯到决策和结果 | [领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md)关联来源、触发、评估与任务。 | **Mock 的只读链路已验证。** Web 可核对来源类别、独立审批、原执行确认和已记录终态；状态更新或切换任务后须重新核对。不显示原消息或虚构决策理由，真实 Agent 的决策级追溯仍未验收。 |
| 追问、停止、恢复，不丢原任务 | 面板可看到续收的人类消息、交还原因、停止和针对投递失败的重试。 | **Mock 已验证。** 人类转向优先、取消等待执行确认、断线时核对原执行，不盲目重新派发；未验证真实执行端。 |
| 从 GitHub 或飞书下单，在原线程收到结果 | 原型 README 描述 GitHub 与可选飞书入口，以及在原会话回填结果。 | **没有真实渠道验收。** Web 主链路先行；飞书等渠道仅合成事件与回执，真实 GitHub／飞书接单和回复未完成。 |
| 选择由哪个 Agent 执行 | 面向单个代码库，作为 DeepSeek Harness 的扩展。 | **设计不同。** Rundo 的任务生命周期与 Agent 分离，目标是可替换的本地 Codex／Qoder；目前是协议和 Mock 验证，不是经过真实登录的执行。 |

## 云端 Web 验收用例

1. 启动隔离的 Web Mock 演练。使用仅包含合成数据的项目 A 和 B，不连接真实渠道或 Agent。
2. 保持 A 运行，点击「等待结果」，然后从同一工作台提交 B。核对 B 的接单发生在显式释放 A 之前。记录从提交到界面显示结果的时间，但不当作生产 SLA。确认 A 未被取消，且不显示 A 的上下文为 B 的上下文。
3. 刷新注意力收件箱。B 的审批在「需要核对」，A 在「后台进行中」。若 B 的详情读取失败，应显示已接单，并可用原任务 ID 重新读取，不再次提交。

[Web 控制器 Mock 回归](../tests/unit/contract/web-channel.test.ts)用固定的挂起流覆盖上述并行接单、审批分组和详情失败分支，不依赖固定任务时长。[实际云端 Chromium 验收](../scripts/web-browser-proof.ts)的 `--synthetic-overlap` 走相同页面，分别验证并行接单和首个详情读取失败。夹具用显式信号释放 A，不调整正常任务的运行时长。[V1.8 验收状态](v18-readiness.md)区分功能证据与待验收环境。

## V2.2 增量：区分接单与执行结果

设备部署者可为已固定本机审批的绑定显式开启 `observe: true`。所有者的只读查询分别返回最近命令回执和设备最后报告的运行或终态，不能用回执代替完成，也不修改云端任务。设备不转发任务文本、日志或凭据。没有观察时状态为空；最后联系时间不是在线证明。已撤销或到期的租约不可查询。

[云端回归](../tests/smoke/runtime-device-owner.test.ts)在真实运行端与合成 ACP 会话之间验证先观察运行、再释放终态并收到成功；[数据库回归](../packages/db/test/postgres-runtime.test.ts)验证失败状态、幂等重投和跨所有者隔离。Web 工作台可从「端云设备与 IM」手动查询当前任务的设备回执和最后报告状态；[浏览器验收](../scripts/proof-device-status-browser.ts)验证回执不等于结果，并验证撤销后无法读取。自动刷新、复连后恢复观察与真实跨网络验收仍未完成。

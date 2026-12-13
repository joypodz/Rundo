# 重构后的架构复核

[范围和版本](README.md) · [聊天交互](08-chat.md) · [实施与实测](04-progress.md) · [如何新增能力](05-extension-guide.md) · [验收步骤](06-reproduce.md)

## 产品判断

**建议把 Rundo 做成能持续跟进工作、允许用户选择执行体的个人助手。** 用户最常做的是发起、补充、看进展、核对和接收结果。这些动作应该跨执行体保持一致。用户换模型或换 Agent 时，仍能找到之前的工作，知道谁处理了哪份输入，哪些动作待确认。允许重写的价值在于消除旧实现的阻力。每一次拆分都应能解释它解决的用户问题，并能用失败实验或维护边界检验收益。

本轮给出了本机可运行版本。最有把握的是已批准动作的边界、恢复路径、活动可达性、可声明的扩展和本机负载表现。仍欠缺真实工作里的任务成功率、主动提醒的干扰程度、多设备长期恢复和不同执行器的实际兼容性。继续加工具数量无法回答这些问题。

## 一项工作如何传递

```mermaid
sequenceDiagram
  actor P as 用户
  participant U as Rundo Web
  participant H as 本机宿主
  participant D as 事务存储
  participant E as 已登记执行体
  P->>U: 输入目标或选用扩展草稿
  U->>H: 提交工作与请求键
  H->>D: 按所有者和工作区去重并冻结内容
  D-->>H: 接单提交结果
  H-->>U: 工作编号及待批状态
  P->>U: 核对执行体与完整输入
  U->>H: 批准当前动作或拒绝
  H->>D: 记录精确决定
  opt 已批准且可领取
    H->>E: 发起握手和能力协商
    U->>H: 为前台任务订阅输出
    H->>D: 复核批准、当前登记和取消并消费首发许可
    alt 许可有效且消费成功
      H->>E: 发出已冻结的首条指令
      E-->>H: 可见输出与执行回执
      H->>D: 按运行顺序提交记录
      H-->>U: 通知前台读取可见内容
      U->>H: 单独核对终态和完整性
    else 许可已失效或状态不明
      H-->>U: 未发出或需要核对
    end
  end
```

图中是普通本机 Web 首发的简化顺序。箭头表示业务事实的接收方，浏览器只能访问经鉴权的宿主。握手本身可能启动一个已登记的进程，首条指令仍有更晚的许可检查。发送承诺和外部收到指令之间存在无法靠本地事务消除的窗口。进程在这一段退出时，盲目重试会使真实操作执行两次。恢复应根据原始工作号与对端核对。某个时间点没有看到输出也无法证明工作尚未开始。

| 扩展或修改 | 先看哪里 | 容易踩到的边界 |
|---|---|---|
| 加一个按钮、页面或偏好 | [清单结构](../../packages/protocol/src/web-extension.ts) → [动作解析](../../packages/core/src/session/web-actions.ts) → [宿主页面](../../apps/web/src/chat/extensions.ts) | 入口只产生候选文本或导航。不能借填入草稿调用执行或批准 |
| 引入兼容的 Agent | [登记目录](../../apps/server/src/runtime/agent-directory.ts) → [选择与审批](../../apps/server/src/gateway/acp-options.ts) → [首发检查](../../packages/core/src/session/first-prompt.ts) | 不能用同名程序、默认模型或另一个工作区替代已批准目标 |
| 换存储、优化查询 | [SQLite 索引](../../packages/db/src/runtime/work-index.ts) · [PostgreSQL 索引](../../packages/db/src/runtime/postgres-activity.ts) | 索引筛选候选。读取审批、执行或敏感内容仍需原始权威记录 |
| 改流式输出、恢复或活动 | [服务端订阅](../../apps/server/src/session/output-stream.ts) → [当前对话](../../apps/web/src/chat/watch.ts) → [执行记录](../../apps/web/src/chat/progress.ts) | 丢失提示要可复读，预览不推进持久游标，连接关闭不等于成功 |
| 改桌面入口 | [插件](../../integrations/codex/README.md) → [本机配对](../../apps/server/src/terminal/desktop.ts) → [浏览器兑换](../../apps/server/src/security/local-acceptance.ts) | 配对只开有限状态和单向交接。插件不持有审批凭证，登录后的 Web 会话独立 |
| 加入结果验收 | [回复评价](../../packages/core/src/session/reply-review.ts) · [运行回执](../../packages/core/src/session/receipts.ts) | 对文字的认可、文件验收、执行成功、外部投递四种事实分开记录 |

## 为什么只借鉴部分设计

**“一切皆 Tool”可以统一动作契约。** 调用方能描述动作，不代表它拥有执行许可。实际系统需要区分界面的本地操作、可信宿主命令、模型工具和高权限执行服务。菜单展开、切换筛选、保留选区都在本地完成。任务提交、审批和发送各自有前置条件。模型工具只发布明确允许的子集。给每个界面控件都发布模型工具会扩大可见范围、增加上下文和版本成本，也增加误触机会。

| 公开设计 | 可验证的能力 | 对 Rundo 的选择 |
|---|---|---|
| [DeepSeek Harness](https://www.deepseek.com/harness/zh/) 与 [Super Agent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md) | 前者用插件组合运行循环、存储和界面，后者分开来源、核心引擎、判断、执行与外部效果 | 接口可替换，事务与权限保持统一。第一阶段继续让登记的外部 Agent 负责自己的推理循环 |
| [OpenAI Plugin Extensions](https://developers.openai.com/plugins/build/extensions) 与 [MCP 扩展规范](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#mcp-app-entrypoints) | 宿主声明侧栏等入口，应用工具可服务于人的直接交互 | Codex 内采用标准入口。Rundo 自身要另外定义宿主支持的按钮和设置，两个插件格式分别校验 |
| [OpenCode GUI](https://opencode.ai/docs/build/plugins/gui/) 与 [Open WebUI Functions](https://docs.openwebui.com/features/functions/) | 已有产品支持图形面板、设置或回复下的操作。前者的 GUI 接口仍是实验性，后者支持管理员启用 Python 扩展 | “其他 Agent 都没有采纳”并不成立。开放范围取决于谁能安装代码、谁承担兼容成本，以及操作是不是跨客户端可用 |
| [VS Code 的扩展边界](https://code.visualstudio.com/api/extension-capabilities/overview#no-dom-access) | 通过稳定扩展点提供能力，保留内部界面结构的修改空间 | 普通扩展不接触页面 DOM 和全局状态。先用宿主控件满足高频操作，出现可复现的表达缺口再增加控件 |
| [Dot 的工作方式](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot) | 接受目标和上下文，可以在多次交互之间继续工作 | 首屏保留一个输入区，点击头像可看活动，执行记录按需查看，重要决定靠近工作。主动记忆、跨会话读取和主动外发另行明确授权 |

公开资料能说明产品提供的接口及公开限制。对团队成本和取舍的判断属于 Rundo 的工程分析，不能替其他厂商解释内部决策。

## 再往前做什么

1. **先判断真实任务有没有交付。** 用相同目标、权限、截止时间、工具与预算，分别测试单执行体、固定流程和隔离并行。独立核验产物、覆盖的输入以及送达对象。保留重做和人工干预成本。按[验收协议](03-gates.md)分组报告，不用合成对端代替真实任务分数。
2. **在扩展作者确实遇到限制时再开放服务。** 先让独立作者制作两个可安装的实际包。若都需要同一类数据，定义最小字段、作用域、取消、时限、可见预览、停用和失败处理。涉及写入时另有准确的确认和回执。未经隔离的第三方脚本、全量任务读取和任意网络代理不进入普通包。
3. **拆解尚存的大型装配文件。** Web 有独立的布局、选择、活动和流处理模块，入口仍拼接浏览器脚本。运行端也保留了较大的任务路由与账本。下次新增一项跨端行为时，优先提取带类型的状态转换，保持源码运行和独立构建行为一致。迁移按用户路径逐条切换，同一工作不能有两个可写实现。
4. **让规模决定基础设施。** 数据量、磁盘等待、读写争用和跨设备需求分别测量。5 万至 25 万条本机合成历史支持保留 SQLite。若慢盘或并发写入使首屏或停止门槛失守，先复查事务持锁和事件循环，再比较专用写入进程或 PostgreSQL。只有跨实例确实需要时再评估额外共享服务。

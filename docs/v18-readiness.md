# V1.8 交付与验收对照

**结论：Web Mock 主流程可运行，V1.8 尚未全部实现。** 可运行的代码、Mock 测试通过和真实环境联调是不同状态。测试数量不代表需求完成比例。参见[剩余实现及联调清单](v18-remaining.md)和 [DeepSeek SuperAgent 功能对照](deepseek-parity.md)。

## 四个实施阶段

| 阶段 | 已落地并有验收证据 | 未完成或需要单独验收 |
|---|---|---|
| 1. 基建与协议 | pnpm／Turborepo 工作区，公共 Zod 契约，SQLite 为默认；PostgreSQL 为可选。[Drizzle 核心表](core-schema.md)通过内存 PostgreSQL 测试，[Redis 接单租约](redis-ingress.md)通过 Mock 测试。 | 预览任务账本尚未切换到核心表。真实 Redis、多实例、生产数据迁移和故障切换未验收。 |
| 2. 驱动与本机守护 | 本机启动、逐题初始化（确认后写入）、Agent 声明和配对；SQLite Mock WSS 续传、令牌范围及撤销；设备状态支持显式 50 毫秒有限微批，批次仅认原租约的完整回执；合成 ACP、HTTP/SSE 和 Webhook 契约；Linux 单文件只读检查。 | 已登记的 Agent 不会因此获得运行权限。真实 CLI 登录态、Agent 执行、通用插件沙盒、真实端侧性能和公网隧道未验收。 |
| 3. 服务与渠道 | Hono 回环服务、幂等接单、任务树、Mock MCP、暂停恢复、级联取消与 Mock 操作者待发送指令优先；签名的 Mock 完成申请在操作者指令未确认时暂缓结算；合成渠道的验签、原线程回执和 SQLite 只读巡检；Mock 托管租约和合成凭据。 | 真实机器人、E2B、预算计费、正在发送的指令抢占和真实驱动结算前门禁、跨服务实例投递协调未验收。模拟租约不是实际云资源。 |
| 4. Web 与编辑器 | Vite 构建模式用 React 显示注意力收件箱、计划步骤、画布任务树和产物列表、设置导航；Tailwind 编译的样式仅用于构建版工作台的选定区域。源码演练仍无需构建。VS Code 扩展用 Mock 宿主和回环 API 验证。 | 设置表单、画布其余面板和审批控制器仍由原实现管理；尚未采用完整的 shadcn 组件体系。云端 Chromium 已验证键盘焦点、桌面/窄屏布局、Mock 计划审批和锁定清空。人工视觉评审、实际编辑器宿主、终端直播、真实成本和远程浏览器接管尚未验收。合成 ACP 的只读模型／推理视图已在构建版 Chromium 验证了更新、断开及锁定；不是实机 Qoder。 |

## Web 验收清单

| 场景 | 可重复核对的结果 | 自动化证据 |
|---|---|---|
| 接单、审批、取消、续读 | 丢失回执后保持原请求 ID；取消请求不等于远端已确认停止；恢复待核对不重新派发。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts)、[控制平面](../tests/unit/contract/control-plane.test.ts) |
| 跟随时继续接单 | 跟随 A 时能提交 B；只脱离 A 的页面订阅，不取消原任务。B 有独立回执，详情加载失败也不要求重复提交。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 注意力收件箱 | 构建版和源码版共享审批、计划、模拟接管、恢复及巡检数据校验和操作；锁定时清空卡片，旧请求晚到不会恢复旧视图。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts)、[React 视图](../apps/web/test/inbox-view.test.ts) |
| 原线程卡片和附件 | 已结束的 Slack／飞书模拟任务结果超过 4,000 字符时改为私有附件。仅原所有者和原线程可读取，Web 可明确下载。状态流分批间隔 400 毫秒，不向真实渠道发送。 | [渠道结果](../tests/unit/contract/channel-result.test.ts)、[分批状态](../tests/unit/contract/channel-progress.test.ts)、[Web 原线程](../tests/unit/contract/web-thread-preview.test.ts) |
| 工作台顶部预算入口 | SQLite Mock 托管开启且本人配置额度后，才显示当日 UTC 模拟已用／上限。点击重新核对可用能力，直达审批与安全设置；锁定、隐藏或令牌变更清空显示。没有真实收费。 | [状态条](../tests/unit/contract/web-pulse.test.ts)、[Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 本机授权目录 | 默认关闭；明确启用后，设备设置只读核对本机 CLI 已授权的别名和可用状态。撤销立即影响下次核对。 | [跨身份、撤销与迟到响应](../tests/unit/contract/local-workspace-aliases.test.ts) |
| 统一引用选择 | 输入 @ 或按 Alt+↓ 打开，Agent 声明和项目私有产物分组。Escape 关闭并恢复焦点；输入法组合、切换项目和迟到响应不会打开或恢复旧引用。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 人类转向复核 | 对端回执不明时不会越过或重发；仅本人可放弃一个已进入复核的原指令，放弃并不取消远端动作。后续队列或新的模拟完成申请可继续。 | [转向回归](../tests/unit/contract/mock-steering.test.ts)、[Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 模拟计划步骤 | 构建版可通过 React 控件改节点和勾选状态；未保存的编辑会阻止确认，旧计划的编辑回调不能改当前计划。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts)、[React 视图](../apps/web/test/inbox-view.test.ts) |
| 画布和设置导航 | 任务树只显示已校验的拓扑、审批和模拟耗时；私有产物的预览、完整读取、子任务授权与差异审查分开；设置按实例能力显示。切换任务、锁定或关闭后，旧画布或设置动作不生效。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts)、[React 视图](../apps/web/test/inbox-view.test.ts) |
| XLSX 私有单元格批注 | SQLite 和可选 PostgreSQL 的 Mock 任务所有者可批注首个可见表的可见非公式单元格。只存工作簿哈希、坐标和批注；以同一原文件重新预览可读取旧批注。不会存文件或计算公式。 | [XLSX 隔离验证](../tests/unit/contract/mock-workbook.test.ts)、[Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 模拟托管额度 | 设置可按所有者限制预约日（UTC）的虚构点数；未启动的释放或到期归还占用，已记入启动意图的保留为模拟已用。重试不重复占用，不产生真实计费。 | [Mock 预约预算](../tests/unit/contract/mock-hosted-leases.test.ts)、[Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 工作台样式 | 构建版同源加载 Tailwind 编译的局部 CSS，保留按钮语义、选中态和键盘焦点样式；源码版仍走原样式。不加载 CDN 或全局重置。 | [构建验证](../scripts/verify-web-build.ts)、[回环冒烟](../scripts/smoke.ts) |
| Web Agent 模拟声明 | SQLite Mock 设置可粘贴本机 ACP 清单，先预览再明确保存。只保存按所有者隔离的展示字段，不保存命令、环境变量名或认证字段名，不加入 Composer 可引用列表。 | [Web 声明](../tests/unit/contract/web-agent-declarations.test.ts)、[Web 控制器](../tests/unit/contract/web-channel.test.ts) |
| 普通、直连、智能分派 | 直连禁止子任务；智能分派先生成草案，审批绑定当前版本；主任务开始后才产生对应 Worker。默认方式只影响尚未编辑的草稿，新树深度和新草案模板限制不追溯旧任务。 | [计划与设置](../tests/unit/contract/mock-web-plan.test.ts) |
| 项目与引用 | 只能引用同一操作者、同一项目的授权产物；Agent 名称是声明引用，不启动真实 Agent；小文本文件只在显式保存后上传到本机预览。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts)、[本机独立示例](../tests/unit/contract/web-demo.test.ts) |
| 任务画布 | 显示实际记录的父子关系、状态和 SQLite Mock 已观察执行耗时；可精确选择在线空闲 Mock 节点，节点不可用就不自动改派；旧任务缺少可信记录时不补造。所选 Mock 节点可以复用状态流跟随最近 20 条固定标签记录，按原序号续接并去重；停止跟随不取消任务，切换节点或锁定时隔离记录。不显示真实终端、命令、提示词或 Token。CSV 只展示文本，Markdown 不加载 HTML、图片或链接；小型 XLSX 可单独预览首个可见表，仅显示有限文本与单元格位置。 | [Web 控制器](../tests/unit/contract/web-channel.test.ts)、[CSV](../tests/unit/web-csv-preview.test.ts)、[Markdown](../tests/unit/web-markdown-preview.test.ts)、[XLSX](../tests/unit/contract/mock-workbook.test.ts) |
| 私有差异与批注 | 选中差异片段后生成独立的私有预览；认可后只能在内存预演，不写文件。报告批注绑定原文；可明确复制一条到空白 Mock 草稿，既有草稿不覆盖，不自动提交或转发。单独的 XLSX 预览不保存工作簿，不支持批注、公式计算、宏、外链或格式化。 | [差异计划](../tests/unit/contract/mock-diff-plan.test.ts)、[报告批注](../tests/unit/contract/mock-report-annotations.test.ts) |
| 本机短文本 | 显式计数或清除行尾空格；没有任务、沙盒或模型，不会把待确认的提交自动换道。 | [短文本接口](../tests/unit/contract/mock-fast-text.test.ts)、[Web 控制器](../tests/unit/contract/web-channel.test.ts) |

### XLSX 预览边界

SQLite 和可选 PostgreSQL 预览共用同一个无账本的本机入口。仅当用户选择文件并点击预览时，将最多 32 KiB 的受支持 XLSX 发送到本机回环服务，返回第一张可见表中有限单元格。不解压到磁盘，不执行宏、公式或缓存计算，不访问工作簿链接。工作表元数据、共享字符串和内联单元格只按受限的 [SpreadsheetML 格式](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/structure-of-a-spreadsheetml-document) 读取；压缩数据使用 [Node.js 有输出上限的解压接口](https://nodejs.org/api/zlib.html)。不支持的工作簿会明确报错，可先另存 CSV。已使用 SQLite 预览和模拟文件验证，独立 PostgreSQL 路由验收已写入脚本，未在本轮连接数据库。

## 先验收什么

1. 用 `pnpm demo:web --project-sample` 体验 Web；使用当次临时令牌和合成项目，停用后清理数据。不需要 PostgreSQL、机器人、模型账号或真实文件。
2. 开发验收用 `pnpm check` 和 `pnpm smoke`。用 `pnpm verify:web-build` 构建并比较 Vite 产物与源码；用 `pnpm demo:web --project-sample --built-web` 让同源服务使用构建产物。干净目录验证脚本会分别跑源码和构建产物的回环冒烟，可另加 `--mock-transports` 验证 WSS。
3. 真正对外联调前，先检查[隔离环境与授权条件](staging-validation.md)。有独立隔离环境后，可先验收真实编辑器和一次无副作用的 Agent 流程，再考虑外部渠道及付费沙盒；不要将回环预览暴露到公网，也不要把测试凭据写进仓库。

目录与入口见[项目结构](project-layout.md)，技术边界见[功能现状](feature-status.md)。

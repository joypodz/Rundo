# 怎样复核这次改动

[实施记录](04-progress.md) · [验收场景](03-gates.md) · [扩展接入](05-extension-guide.md)

所有测试用合成消息、合成身份和隔离的临时目录。这里的“浏览器”指在隔离配置下运行的 Chromium，“真实 PostgreSQL”指临时创建的原生服务器进程。浏览器不接触用户平时的配置。数据库实验不使用已有数据目录、账号或连接字符串。不要在基准测试之间共享运行目录、任务、数据库或浏览器。对照两版时暂停其他构建和高负载程序。

## 仓库验收

从根目录使用 Node 24.4+、pnpm 11.25.0。使用干净检出，或把包含所有新增文件和修改的精确 Git 树传给 `--tree`。浏览器开发检查和 Linux 发布检查是分开的。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build
bash scripts/verify-clean-preview.sh --private-sdk --mock-transports
node --test packages/db/test/postgres-runtime.test.ts
RUNDO_VERIFY_UNIX_SOCKET=1 pnpm exec vitest run --project integration tests/smoke/unix-daemon-ipc.test.ts
node scripts/check-web-extension.ts --schema
node scripts/check-web-extension.ts examples/web-extensions/weekly-review.json
```

- 离线安装时另行配置离线 store 和 registry 元数据缓存。干净预览会清空调用方环境，独立安装锁文件，调用检查、构建、Web 资源、CLI、源码启动、回滚、接入和冒烟等证明。`--private-sdk` 与 `--mock-transports` 增加临时 SDK 消费者和模拟 TLS 对端。`--release` 要求的原生隔离、受信浏览器等步骤不能用开发证明代替。
- `pnpm check` 的数据库用例包含 PGlite。下方单独的真实 PostgreSQL 双连接测试验证跨连接锁等待和回滚时序。原生测试没有生产数据库或真实厂商访问。
- 单独重验 Web 资源时，在 `pnpm build` 后依次执行 `pnpm exec node tests/helpers/web/build.ts`、`pnpm exec node scripts/verify-web-build.ts`。Vite 打包前由 Node 固化浏览器函数的源码文本。验证器逐字节比较工作台与聊天脚本，覆盖本机帮助和模型对话两种页面配置，并单独检查 HTML、样式、脚本语法和演练资源隔离。
- `integrations/codex` 使用独立锁文件。进入该目录执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm test`。回到仓库根目录后可运行 `node integrations/codex/tests/paired-runtime.mjs`。测试通过 `script(1)` 创建隔离的交互终端，启动合成运行器，检查单次配对、连接、状态与撤销。实际用户连接方法见[桌面指南](../../integrations/codex/README.md)。

## 安装与开发启动

详见[入口设计、对照和验收](09-developer.md)。安装包和开发脚本的伪终端回归使用 Python 3 的标准库。只有这些证明脚本需要 Python。以下从仓库根目录运行。

```sh
pnpm pack:cli
node scripts/proof-installed-cli.mjs
node scripts/proof-dev-preview.mjs
node scripts/proof-dev-preview.mjs --npm
```

独立安装脚本在受控临时 HOME 和 npm 前缀中工作。若提供下节两个浏览器变量则执行真实页面，否则走同一回环 HTTP。开发预览脚本必须有浏览器。首次安装测试仅从缓存离线安装依赖，给 `pnpm_config_store_dir` 和 `pnpm_config_cache_dir` 指定预热的 pnpm 存储与元数据。测试 npm 路径时另设 `npm_config_cache` 指向已缓存 `npm exec --package=pnpm@11.25.0` 的临时缓存。安装及开发验收都使用合成的原生程序，桥接层运行锁定的 ACP 实现。

## 操作体验与恢复

准备单独的本机工具目录，内含 `node_modules/playwright-core`。把 `RUNDO_BROWSER_TOOL` 设为工具目录的绝对路径，`RUNDO_BROWSER_EXECUTABLE` 设为受信 Chromium 可执行文件的绝对路径。可选 `RUNDO_BROWSER_PROOFS` 为专用空目录，用于保存合成截图。先完成上面的构建，再从仓库根目录顺序执行。

```sh
node tests/proofs/web-entries-local.mjs
node tests/proofs/web-receipt-browser.ts
node tests/proofs/local-followup-cap-browser.ts
node tests/proofs/web-im-browser.mjs
node tests/proofs/web-composer.mjs
node tests/proofs/web-dialogue.mjs
node tests/proofs/web-stream-recovery.mjs
node tests/proofs/web-latency.mjs 36
pnpm exec vitest run --project integration tests/integration/agent-directory.test.ts tests/integration/web-personal-context.test.ts
node integrations/codex/tests/view-browser.mjs
node integrations/codex/tests/handoff-browser.mjs
```

- 入口测试检查源码及构建版本，包括无代码创建个人页面、重复项目校验、固定、重新打开和批准后只执行一次。聊天测试覆盖 320、375、768、1440 像素宽度，明暗主题、中文、长文本、草稿、批准、终止、动态、跨页、补充、扩展偏好、页面勾选回执缺失和迟到结果。剪贴板写入只会进入测试替身。断流试验主动丢弃数据帧与读取回执，恢复时检查是否保留选区及滚动位置、是否重复发送。
- 输入框测试在 320、375、768、844 和 1440 像素检查输入法、键盘、权限说明、活动栏切换、标题开关及草稿。每组只能有一次创建，不能批准、启动或在未点眼睛图标前读取标题。多轮对话另测 320、375、1280 和 1482 像素，每组七条合成消息分别批准，再引用最后一条发起第八条请求，最后一条保持待确认。检查无外部访问、原始复制、断开的代码围栏、审批原文、返回当前任务和引用不覆盖草稿。详细行为见[聊天设计](08-chat.md)。
- 延迟测试中，每轮从空白话题开始，在捕获阶段记录点击批准的时刻。用 `requestAnimationFrame` 记录回复文本、完成后的评价按钮首次可见的时刻。合成 ACP 进程立即回复。包含浏览器、HTTP、接单后的调度和进程启动。没有真实模型推理，不能推导用户看到真实回答的时间或物理屏幕刷新的精确时刻。
- 桌面资源检查默认使用插件目录中构建好的包。`RUNDO_PLUGIN_PROOF_ROOT` 可指向已经安装的独立插件根目录。测到的是插件资源、消息协议和本机 IPC。Codex 宿主原生侧栏的实际可见性还需要在原生应用中确认。

## 本机性能和干扰测试

```sh
node tests/proofs/control-latency.mjs 100 180
node tests/proofs/start-latency.mjs 30 650 --strict
node tests/proofs/stream-idle.mjs
node tests/proofs/work-index.mjs
node tests/proofs/activity-pages.mjs
node tests/proofs/workload.mjs 1 50 20 50000 default stress --strict
node tests/proofs/workload.mjs 1 50 20 50000 wal stress --strict
```

1. 停止试验先启动 A，卡住 B 的 `session/new`，请求停止 A，180 ms 后放行 B。比较 HTTP 回执、A 收到信号和双方终态。启动试验则卡住 A，单独批准 B，650 ms 后放行 A。`--strict` 要求每轮 B 先收到指令。两组都检查每一次实际发送。
2. 四条流各有独立游标。空闲 2 秒期间加入 20,000 次其他任务的通知。测一次本机唤醒，另一次刻意缺失通知。计数单位是一次完整读取，包括状态与输出两次查询。检查取消后的释放和停止读取。
3. 候选扫描使用文件 SQLite，在 50,000 条历史外建 10,000 条已批准工作，分别测全部可用、排在前面的 9,984 条配置过期、全部过期和审批集中到期。另测 128 包菜单首屏，分别固定 0 和 3 个页面。活动页用其他工作区占据最近 49,920 项和从尾部 120 项开始的两种分布，检查读取集合。
4. HTTP 压测用独立 Worker 计划发起时点。50 秒内每秒 20 个待批接单和 2 次列表读取，开始前有 12 次提交和一次读取预热。`post` 和 `get` 从计划时点开始，`issuedToParsed` 从实际发出开始，包含本机网络和解析。`driverLag` 是发压器延迟。另记事件循环、峰值在途请求、失败、失败后是否有回执、整个进程 CPU 和每 250 ms 采样的 WAL 文件最大观测值。短暂的文件峰值可能被漏采。检查 `errors`、`over150` 和样本数后再看分位数。`--strict` 使请求不会早于计划时点发出，不代表达到性能目标。
5. 从旧版目录运行当前测试脚本的绝对路径时，运行端模块从当前工作目录导入，工装从脚本目录导入。两次都要安装该版本的冻结依赖。仅对存在相同接口和语义的部分做版本比较。旧版尚无的评价、活动和分区查询只能和首次实现这些能力的开发阶段比较。

## 可选 PostgreSQL

非 root 用户将 `PG_BIN` 设置为已验证的本机 PostgreSQL 工具目录，须含 `initdb`、`pg_ctl` 和 `postgres`。运行前关掉无关负载。每个脚本都新建一个 0700 私有目录，只开 Unix 套接字，校验 `fsync` 和 `synchronous_commit`，结束时停库清理。测试没有接收外部连接字符串的入口。

```sh
node tests/proofs/postgres-grants.mjs "$PG_BIN" 50
node tests/proofs/postgres-intake.mjs "$PG_BIN" 1000
node tests/proofs/postgres-activity.mjs "$PG_BIN"
node tests/proofs/postgres-work.mjs "$PG_BIN"
node tests/proofs/extension-menu.mjs "$PG_BIN"
node tests/proofs/postgres-recovery.mjs "$PG_BIN"
```

- 授权试验要求不同连接竞争时，一次合法登记只能消费一次。暂停、等锁期间过期、撤销、事务失败、重开、安装和偏好版本竞争都要单独检查。
- 接单试验按 1 和 8 个连接闭环写入同一所有者的普通待批任务。每组 1,000 次，包含持久提交、审批和登记，未加记忆规则。可按旧、新、新、旧顺序运行减少机器温度和负载趋势的影响。吞吐量无法等同于开放到达的 HTTP 服务容量。
- 最近活动、深分页和调度使用真实 SQL 查询及合成批量夹具，准备数据和预热不计入查询时间。分位数用升序最近秩法，报告毫秒。30 个样本的 p99 就是最大值。保留原始点，避免从少量长尾样本推断容量保证。
- 扩展菜单在 SQLite 和原生 PostgreSQL 分别用同样的 128 包、每包 4 个动作和 0 到 3 个固定页。每组预热 20 次后采样 300 次。计入读取、验证和 JSON 序列化，不含 HTTP。另查首项和末项之后的读取、跨所有者隔离以及响应中没有模板和清单内容。
- 故障恢复试验也需要上文的隔离浏览器。用合成 stdio 对端启动四个任务，持有一笔输出事务，观察另一个任务的取消回执，再释放事务并触发回滚。检查新任务被拒绝，浏览器保留草稿，可以停止其余任务，其他连接写入的有效停止意图也能送达。

## 一次串行执行并保存指标

[统一入口](../../tests/proofs/runtime-gates.mjs)只接受尚不存在、父目录属于调用人的绝对结果路径。子进程只带必要环境变量，各用单独的临时主目录。参考和候选顺序执行。使用不接触已有工作区的可信测试机。下例假定 `REFERENCE` 指向冻结依赖已安装的原始提交 `a539b86`，`LAB` 指向本次新建的私有输出目录。

```sh
CANDIDATE="$PWD"
LAB="$(mktemp -d)"
(
  cd "$REFERENCE" && node "$CANDIDATE/tests/proofs/runtime-gates.mjs" --out "$LAB/before" --reference
)
node tests/proofs/runtime-gates.mjs --out "$LAB/after" --pg-bin "$PG_BIN" --browser
node tests/proofs/index-upgrade.mjs "$REFERENCE" > "$LAB/upgrade.json"
node tests/proofs/git-rollback-latency.mjs --reference "$REFERENCE" --rounds 6 > "$LAB/rollback.json"
node tests/proofs/runtime-gates.mjs --out "$LAB/repeat-after" --pg-bin "$PG_BIN" --browser
(
  cd "$REFERENCE" && node "$CANDIDATE/tests/proofs/runtime-gates.mjs" --out "$LAB/repeat-before" --reference
)
node tests/proofs/workload.mjs 1 50 20 0,250000 default stress --strict > "$LAB/scale.json"
node tests/proofs/workload.mjs 3 35 1 50000 default one-tab --strict > "$LAB/personal-current.json"
(
  cd "$REFERENCE" && node "$CANDIDATE/tests/proofs/workload.mjs" 3 35 1 50000 default one-tab --strict > "$LAB/personal-reference.json"
)
```

- [Git 回滚](../../tests/proofs/git-rollback-latency.mjs)在临时目录初始化一次性仓库，交替运行当前代码与受信参考代码。省略 `--reference` 时只跑当前版本。每次都建立快照、修改和封存，拒绝自动端点、预览、拒绝错误确认码、重新预览并执行正确恢复。逐步核对正文、HEAD、暂存区与 stash。计时从快照开始，结束于恢复后核对用户编辑的结果。只统计驱动直接发起的同步 Git 命令，排除建库、断言辅助和 Git 内部的子进程。进程统计只在独立测试进程启用。两组各 6 次只适合判断调用量和耗时量级。
- 个人低频试验先跑交付候选，再跑参考版本。各轮在 5 万条已完成历史上每秒发起一个接单请求，按固定种子调整秒内时刻。列表在独立请求链上刷新，上一页返回后等待 1.2 秒再读，故两版读取数可能不同。记录接单、列表、未回执及按消息号复查结果。该脚本不模拟整个页面。
- 第一轮原版先跑，第二轮改版先跑。启动优化后只复测了候选，使用最近一次测到的原版作为对照。最终在 Git 调整后又运行一轮，原版先跑。因此有三次原版和四次候选测量。后续复现应另建空目录保留每次的结果。每轮各自报告，不能将 p95 的均值当作总体 p95。出现失败时先核对丢失回执。另用空库和 25 万条已完成任务，在默认日志上重复同样的到达率和时长，造数、数据库升级、预热另计。该补测仅覆盖改版。
- 对照只测相同的四项，包括两种日志模式、慢握手中的停止和独立启动。`summary.json` 列出每一项的实测值、规则与判定。参考版本未达到新目标也保留数据。候选版的判定不通过时会退出为非零。脚本异常、缺失测量或数据不一致使两版都失败，缺少汇总文件不能当作通过。
- 不提供 `--pg-bin` 时略去 PostgreSQL 和大模板的双库对照。不提供 `--browser` 时略去页面延迟。浏览器计时单独报告，保留全部轮次，不把合成对端当作模型速度。PG 并发接单、故障恢复、界面操作和实际桌面交接需按前文另跑。交互终端还要运行 `node integrations/codex/tests/paired-runtime.mjs --node` 验证直接从 Node 启动。
- [渠道分布](../../tests/proofs/inbox-sources.mjs)从 5 万条 Web 历史开始，保留 77 条 Web，设置 49,920 条同主体旧安装记录和三个当前安装各一条，检查单渠道和多渠道的命中集合与时延。支持 `node tests/proofs/inbox-sources.mjs "$PG_BIN"`。SQLite 记录整库页数和可用页，未承诺自动压缩已有文件。
- [迁移](../../tests/proofs/index-upgrade.mjs)用参考代码新建 5 万条历史和 80 条待批工作的合成库。对三个副本分别首次打开和再打开。计时覆盖账本构造，不包含造数和校验。前后对任务、审批和会话节点按稳定顺序计算摘要，核对外键及安装筛选。脚本的路径参数指向可信源码，从不接受用户数据库。
- 用相同检查跑不同候选时每次使用新的空结果路径。保留失败轮次，记录机器负载和变更点。报告 p95 时先写明成功数和错误数。HTTP 发压器不自动重试，在失败时另查是否存在提交记录。服务端已经提交的请求也不应算成 HTTP 成功。

## 复核首段可见、输入与无障碍

在上文同一套浏览器开发环境下单独执行。不要把有额外审计器的页面耗时并入普通浏览器计时。

```sh
node tests/proofs/web-latency.mjs 60 --trace
node tests/proofs/web-latency.mjs 24 --slow
node tests/proofs/web-latency.mjs 200 --compare-activity
node tests/proofs/web-start-stream.mjs
node tests/proofs/web-interaction.mjs
```

- `--trace` 保留请求类别、起止时间、合成对端收到指令的相对时刻，不保存 URL 和请求或回复正文。对端与页面时间使用同机不同进程的时间原点换算。差值近似反映模型以外的显示开销。对比优化前后时保持测试脚本、浏览器参数和硬件一致。
- `--slow` 依次让合成对端在握手阶段额外停留 0、50、130、350、650 和 1,100 毫秒，循环四轮。实际经过时间还包括启动与屏障释放成本。每档 4 个样本，只用来暴露错过刷新时机的现象。独立的[启动中交互](../../tests/proofs/web-start-stream.mjs)让真实 SQLite 与合成对端继续推进，再单独扣住浏览器的详情回执。只有收到可信终态和完整内容才能显示评价。还要覆盖中途离开、取消和拒绝。
- `--compare-activity` 在同一浏览器和数据库里按关、开、开、关的顺序交替运行，样本数须为 4 的倍数。分别观察发送到待审、批准到回复出现、批准到出现反馈操作的耗时。同时检查打开右栏时，主会话完成的任务会出现在对应历史行。
- [输入与活动](../../tests/proofs/web-interaction.mjs)为本机数据库建立 5 万条历史，在两个窗口尺寸中各做 120 次文本输入，打开活动和加载第二页各 30 次。计时到内容首次具备可见条件的动画帧。验证 4 项最近完成、40 项与 80 项历史、关闭恢复焦点、输入完整、零写入及零单项详情、标题和回复读取。这里没有测真实触屏延迟、系统输入法候选窗或物理屏幕延迟。
- [无障碍抽查](../../tests/helpers/runtime-proof/accessibility.mjs)是可选的开发验收。另备独立临时目录，将固定的 `axe-core@4.10.3` 安装至其中，禁用安装脚本。设置 `RUNDO_ACCESSIBILITY_TOOL` 为该目录绝对路径后重跑 `node tests/proofs/web-im-browser.mjs` 和 `node integrations/codex/tests/view-browser.mjs`。脚本校验测试资源摘要，等待弹窗入场动画完成，抽查名称、标题、键盘辅助与明暗颜色，并单独合成占位文字透明度，检查[普通文字 4.5∶1 的对比度门槛](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)。仅在合成测试浏览器中加载。发布包没有此依赖。[自动检查的限制](https://www.w3.org/WAI/test-evaluate/tools/selecting/)仍适用，未能判定的规则单列，不可据此宣称全面无障碍达标。

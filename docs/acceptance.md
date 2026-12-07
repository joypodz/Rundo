# Rundo 验收边界

## 可重复验证

用项目声明的 Node 和 pnpm 版本，在干净副本运行 `pnpm install --frozen-lockfile`、`pnpm check` 和 `pnpm smoke`。已准备相同锁文件的依赖缓存时，可用 `--offline` 再验收。后者只连接本机回环，使用临时账本和测试凭据；测试结束时关闭服务并清理临时数据。正在运行的预览可用 `pnpm rundo doctor --capabilities` 区分默认 SQLite、可选 PostgreSQL 和实际启用的本地能力。

| 范围 | 已验证 | 不能据此声称 |
|---|---|---|
| 控制平面 | 接单去重、审批、原执行对账、SQLite / PostgreSQL Mock 重启续跑、级联取消、子任务租约、文本产物 | 真正 Agent 执行或安全隔离已上线 |
| Mock 设备和渠道 | 一次性配对、设备状态经 HTTP 与可选回环 WebSocket 重放、签名消息、原线程回执及确认 | 真实设备部署、远程加密隧道、飞书、Slack 或 Telegram 发送或跨网络运行 |
| 客户端 | CLI、回环控制台、VS Code 只读控制器及实际 HTTP 数据连接 | VS Code 编辑器宿主、上下文采集或真实审批交互已验收 |
| 托管执行 | 离线授权计划、模板镜像绑定、限时与费用预算、定时任务只读 | E2B、实际沙盒隔离、计费或凭据注入已验收 |
| 数据层 | SQLite 的旧库升级与恢复；真 PostgreSQL 17 回环 Mock 服务、双连接数据库并发 | PostgreSQL 多实例 Rundo 服务、Redis 协调、跨主机故障切换 |

## 干净副本验收

在干净的 Git 工作区运行 `bash scripts/verify-clean-preview.sh`。脚本打印并验证准确的 Git 树，在临时目录使用项目锁文件安装依赖、运行全量检查和回环验收，不使用已有的 Rundo 令牌或个人 Node 配置。需要离线时，加上 `--offline --store-dir <依赖仓库绝对路径> --cache-dir <包元数据缓存绝对路径>`。它不会调用真实模型、安装编辑器、连接渠道或发布仓库。

## 往真实环境推进时的检查

1. 先选已授权的 Agent 和隔离测试工作区。用无副作用的合成任务验证接单、原执行重连和撤回确认，再单独验证审批与工作区限制。路径前置检查不能替代进程隔离。
2. 实际渠道用已授权的测试会话验证身份映射、验签、重复投递与原线程回执，确认不会回传任务正文或日志。
3. VS Code 在 Extension Development Host 打开任务树，验证重新载入、断开连接和令牌清除；不要用 Mock 宿主结果当作 UI 验收。
4. PostgreSQL 是明确选用的服务端后端，不是运行本地预览的依赖。默认 SQLite，选用 PostgreSQL 后连接失败不回退。已验证临时 PostgreSQL 的双连接并发；多 Rundo 服务进程和公网部署须另设验收。
5. 真实设备需要验证 TLS、配对撤销、身份绑定、工作区隔离和断线恢复。模拟租约、模拟指派及固定子进程夹具不能替代这些验收。真实沙盒还须由独立授权环境验证预算、出网和密钥销毁；不因准备好离线预约就开通或分配 E2B。

可单独用 `node scripts/mock-device-tls-proof.ts`（需 OpenSSL）验证临时证书下的本机加密 Mock WebSocket：拒绝未受信证书与错误令牌，配置信任后可用原租约按序号续传。证书只用于临时回环测试，不能当作已部署真实 TLS 设备网关。

# Rundo V2.0 增量迁移与验收

沿用已验收的账本、审批、幂等、原线程回执和 Mock 回归。SQLite 默认，PostgreSQL 可选，Redis 不作为单实例启动依赖。适用的 ACP v1/v2 探针及合成转向安全门禁继续保留。

1. **抽离核心。** 首步把执行轮询决策放进私有、无运行时依赖的 `@rundo/core`，由既有 HTTP Server 的 SQLite 与可选 PostgreSQL 执行入口共用。账本仍负责事务领取、先写执行意图、恢复和结果落账；核心决定下一步，不直接调用驱动。未来单机 daemon 复用，不把 Server、数据库或 Node 进程 APIs 反向拉入核心。
2. **并行验收通信。** 现有 Mock WSS 回归不撤掉；另验收 SSE 下行／HTTP POST 上行的顺序、脱线续传、作用域和代理行为。之后再单独验收 Unix Socket／Windows Named Pipe 的本地 ACL 和编辑器宿主。轻量唤醒或临时锁不代替持久去重账本。
3. **分开交付。** CLI ESM、带 Web 的 Server 镜像和 VS Code 扩展分别构建验收；大小和可安装性以实测为准。保持 Node ACP 子入口边界。SandboxProvider 先对齐隔离契约，再分别验收 Docker／E2B；不会因接口声明而启用真实资源或降低隔离。

现阶段没有切换默认通信、启动真实 Agent 或发布镜像。以旧入口的 Mock 单测和回环验收证明行为未回退，不能替代新入口和真实集成的验收。

SSE／POST 目前有只含模拟节点忙闲状态的同机回放验收：同一操作者、节点、租约内顺序去重，游标超窗要求重新同步，过期租约不可续读。该测试不注册 Server 路由、不携带真实任务或凭据、不代表已完成端云迁移；现有 WSS 不改。当前云机一般隔离预检未通过，检测到 Codex 命令不代表可安全启动或认证；已有空凭据 App Server 握手证据，不重复跑相同探针或降级隔离。

可单独运行 `node --test tests/unit/contract/synthetic-tunnel-stream-proof.test.ts`。它创建仅回环可见的临时 HTTP 监听器，用临时合成令牌维持 SSE 连接，核对实时 POST 下行、断开后 `Last-Event-ID` 续读、订阅与报文限额、租约到期和清理。没有注册产品路由；此证据也不等于企业代理或实际端云隧道已验收。

官方 [Codex App Server v0.174.0](https://github.com/openai/codex/releases/tag/rust-v0.174.0) 的 Linux x64 固定归档已用发布方 SHA-256 核验。新的 `scripts/codex-sealed-handshake-proof.ts --isolated-runner --preflight` 只核验 namespace、封闭根目录和能力剥离；满足条件再用 `--archive /绝对/固定包.tar.gz` 验证真实 App Server 初始化。此证明只在独立 PID／mount／user／net namespace、无宿主文件挂载、无网络、空配置且无能力的临时环境发送初始化。不会登录、开线程、调用模型、读取用户凭据。反向 RPC 或非预期通知拒绝继续，输出只保留固定结果分类。认证与真实任务仍待单独验收。

## 验收分工

开发验收以 Mock 单元测试及云端同机集成测试为准，无需外部测试账号。真实账号、真实 Agent、设备和外部渠道由仓库所有者在本地独立验收；合成数据通过不等于生产联调完成。账户状态解析先用合成 Codex `account/read` 回包覆盖空账户、禁止刷新、意外身份和不支持接口，不能因此授权任何执行。

沙盒接口与执行后端解耦。可运行 `pnpm exec vitest run --project unit tests/unit/mock-sandbox.test.ts` 验证 Mock 的租约、暂停／恢复、只读、配额和文件清理。它只处理内存中的合成文件与固定状态操作，不接受 Shell 命令或真实工作区路径，也没有接入实际 Docker／E2B。后端切换仍需分别实现并验收。

Web Mock 的托管演练在原有审批和本地租约之后，先创建只读临时替身、读取固定状态并销毁。成功后才记录可跨重启读取的演练回执；`ready` 不表示仍有运行中的沙盒。过期、撤销或预检异常不会恢复或重试旧启动。真实后端仍未接入。

VS Code 扩展源码已归到 `apps/vscode-extension`；原编辑器扩展 ID、回环预览边界和私有发布策略不变。Mock 测试覆盖消息、任务跟随及新目录的宿主验证路径；未发布 VSIX，也未用真实 VS Code 宿主验收。

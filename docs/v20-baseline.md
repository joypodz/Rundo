# Rundo V2.0 增量迁移与验收

沿用已验收的账本、审批、幂等、原线程回执和 Mock 回归。SQLite 默认，PostgreSQL 可选，Redis 不作为单实例启动依赖。适用的 ACP v1/v2 探针及合成转向安全门禁继续保留。

1. **抽离核心。** 首步把执行轮询决策放进私有、无运行时依赖的 `@rundo/core`，由既有 HTTP Server 的 SQLite 与可选 PostgreSQL 执行入口共用。账本仍负责事务领取、先写执行意图、恢复和结果落账；核心决定下一步，不直接调用驱动。未来单机 daemon 复用，不把 Server、数据库或 Node 进程 APIs 反向拉入核心。
2. **并行验收通信。** 现有 Mock WSS 回归不撤掉；另验收 SSE 下行／HTTP POST 上行的顺序、脱线续传、作用域和代理行为。之后再单独验收 Unix Socket／Windows Named Pipe 的本地 ACL 和编辑器宿主。轻量唤醒或临时锁不代替持久去重账本。
3. **分开交付。** CLI ESM、带 Web 的 Server 镜像和 VS Code 扩展分别构建验收；大小和可安装性以实测为准。保持 Node ACP 子入口边界。SandboxProvider 先对齐隔离契约，再分别验收 Docker／E2B；不会因接口声明而启用真实资源或降低隔离。

现阶段没有切换默认通信、启动真实 Agent 或发布镜像。以旧入口的 Mock 单测和回环验收证明行为未回退，不能替代新入口和真实集成的验收。

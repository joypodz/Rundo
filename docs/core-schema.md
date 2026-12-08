# Drizzle 核心表与迁移验收

V1.8 的六张核心表定义在 [Drizzle 模型](../packages/db/src/core-schema.ts)，首次建表使用[版本化 SQL](../packages/db/drizzle/core/0000_core.sql)。使用独立 PostgreSQL schema 和迁移记录，与现有 Web Mock 账本同名的表不会互相覆盖。

- **默认运行不变：** SQLite 继续是默认。可选 PostgreSQL 预览仍使用原有账本；它不会自动运行这套新迁移，不回填或搬移现有任务。
- **本地测试不需要账户：** `pnpm --filter @rundo/db test:core` 用内存 PostgreSQL 执行真实迁移 SQL，再通过 Drizzle 写入合成数据，检查重复执行、原账本隔离、跨所有者引用、预算和审批初始状态。它不是外部 PostgreSQL 部署验收。
- **维护迁移：** 在隔离工具环境中使用已审查的 Drizzle Kit 0.31.11，从 `packages/db` 运行 `drizzle-kit generate --name <迁移名>`，一起审查新 SQL、快照和日志。生成工具不参与正常冻结安装，不要改写已交付迁移。生产接入前另行验证数据切换、备份恢复、真实 PostgreSQL 和 Redis 多实例协调。

核心表仅声明结构。它没有配置认证、保存真实密钥或开启真实 Agent。应用仍需验证授权并约束写入的可见事件，不应写入凭据或不可见推理内容。

# Drizzle 核心表与迁移验收

V1.8 的六张核心表定义在 [Drizzle 模型](../packages/db/src/core-schema.ts)，首次建表使用[版本化 SQL](../packages/db/drizzle/core/0000_core.sql)。使用独立 PostgreSQL schema 和迁移记录，与现有 Web Mock 账本同名的表不会互相覆盖。

- **默认运行不变：** SQLite 继续是默认。可选 PostgreSQL 预览仍使用原有账本；它不会自动运行这套新迁移，不回填或搬移现有任务。
- **本地测试不需要账户：** `pnpm --filter @rundo/db test:core` 用内存 PostgreSQL 执行真实迁移 SQL，再通过 Drizzle 写入合成数据，检查重复执行、原账本隔离、跨所有者引用、预算和审批初始状态。它不是外部 PostgreSQL 部署验收。
- **维护迁移：** 在隔离工具环境中使用已审查的 Drizzle Kit 0.31.11，从 `packages/db` 运行 `drizzle-kit generate --name <迁移名>`，一起审查新 SQL、快照和日志。生成工具不参与正常冻结安装，不要改写已交付迁移。生产接入前另行验证数据切换、备份恢复、真实 PostgreSQL 和 Redis 多实例协调。

核心表不配置认证、保存真实密钥或开启真实 Agent。应用仍需验证授权并约束写入的可见事件，不应写入凭据或不可见推理内容。

## 独立 Mock 兼容演练

运行 `pnpm --filter @rundo/db proof:core-mock`。命令只种入合成 SQLite 任务，在独立内存 PostgreSQL 中运行 Drizzle 迁移并验证一次受限快照导入，不接受数据库连接或用户文件参数。

导入逻辑要求显式启用及独立 32 字节密钥。只取本人内部 Mock 根任务、最多两层子任务、每任务最多 50 条连续公开状态。新账本使用带密钥的替代标识和原序号，不复制原用户名、线程、正文、摘要、凭据、动作摘要或可执行审批。识别同一快照的重复导入；变化或截断必须拒绝，避免覆盖原演练记录。源账本只读，目标事务失败整体回滚。

这是单独的兼容流程，不接管任务执行，不自动迁移，SQLite 仍为默认。外部 PostgreSQL 真实迁移、负载、实例切换和恢复需要另行验收。

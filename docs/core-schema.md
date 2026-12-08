# Drizzle 核心表与迁移验收

V1.8 的六张核心表定义在 [Drizzle 模型](../packages/db/src/core-schema.ts)，首次建表使用[版本化 SQL](../packages/db/drizzle/core/0000_core.sql)。使用独立 PostgreSQL schema 和迁移记录，与现有 Web Mock 账本同名的表不会互相覆盖。

- **默认运行不变：** SQLite 继续是默认。可选 PostgreSQL 预览仍使用原有账本；它不会自动运行这套新迁移，不回填或搬移现有任务。
- **本地测试不需要账户：** `pnpm --filter @rundo/db test:core` 用内存 PostgreSQL 执行真实迁移 SQL，再通过 Drizzle 写入合成数据，检查重复执行、原账本隔离、跨所有者引用、预算和审批初始状态。它不是外部 PostgreSQL 部署验收。
- **维护迁移：** 在隔离工具环境中使用已审查的 Drizzle Kit 0.31.11，从 `packages/db` 运行 `drizzle-kit generate --name <迁移名>`，一起审查新 SQL、快照和日志。生成工具不参与正常冻结安装，不要改写已交付迁移。生产接入前另行验证数据切换、备份恢复、真实 PostgreSQL 和 Redis 多实例协调。

核心表不配置认证、保存真实密钥或开启真实 Agent。应用仍需验证授权并约束写入的可见事件，不应写入凭据或不可见推理内容。

## 独立 Mock 兼容演练

运行 `pnpm --filter @rundo/db proof:core-mock`。命令只种入合成 SQLite 任务，在独立内存 PostgreSQL 中运行 Drizzle 迁移并验证一次受限快照导入，不接受数据库连接或用户文件参数。

导入逻辑要求显式启用及独立 32 字节密钥。只取本人内部 Mock 根任务、最多两层子任务、每任务最多 50 条连续公开状态。新账本使用带密钥的替代标识和原序号，不复制原用户名、线程、正文、摘要、凭据、动作摘要或可执行审批。识别同一快照的重复导入；变化或截断必须拒绝，避免覆盖原演练记录。源账本只读，目标事务失败整体回滚。重复导入也重新核对目标记录，不能用原快照标识掩盖目标数据的变化。

兼容演练包含 SQLite 与 Drizzle 的只读双读核对：比对隔离目标中同一所有者的父子关系、映射状态、事件类型和每条原序号，并拒绝任何可执行审批、丢失或越界记录。两次读取源快照，发现验证期间源已改变则拒绝。结果仅返回通过与条数，不返回标识或内容。

这是单独的兼容流程，不接管任务执行，不自动迁移，SQLite 仍为默认。生产数据库迁移、数据规模与负载、多实例切换和灾难恢复仍需另行验收。


## 临时 PostgreSQL 17 原生验收

在仅监听 `127.0.0.1`、禁用 Unix socket、使用 SCRAM 和一次性测试角色 `rundo_proof` 的全新 PostgreSQL 17 测试集群中，设置 `RUNDO_PG_PROOF_PORT` 与 `RUNDO_PG_PROOF_PASSWORD` 后运行：

```sh
node packages/db/proof/core-postgres.ts --isolated-synthetic --backup-restore
```

在同一临时集群内创建两个随机命名的数据库；不会修改预览或部署的 schema。用真实 node-postgres 驱动运行两次 Drizzle 迁移，核对只有一条迁移记录；从内存 SQLite 导入合成父子任务，检查原序号、无正文/真实身份/可执行审批、失败回滚、重复导入和篡改拒绝。可选的 `--backup-restore` 使用 PATH 上已核对的 PostgreSQL 17 `pg_dump` / `pg_restore`，只归档核心及迁移 schema，复核恢复后的任务关系、轨迹和原库无关表未随备份复制。完成后只删除本次创建的数据库和临时归档。

合成 PostgreSQL 17.12 已通过导入与备份恢复。另加 `--postgres-source` 可在同一一次性集群里创建两个新数据库：一个装载合成预览账本，另一个装载 Drizzle 核心表。源读取连接显式设为只读，仅合格的内部 Mock 根任务及最多两层子任务可用；单条查询最多取 9 个会话、每会话 50 条连续轨迹。越界、错属与断号不截断为成功，也不复制正文、真实用户、原线程或可执行审批。双读期间发现来源变化就拒绝，导入事务在提交前会重新核对；这不是对两个数据库提供原子迁移保证。

SQLite 仍是默认后端。这不是生产数据迁移或切换步骤。

# 任务唤醒：单机与共享部署

- 默认采用 SQLite、本机内存唤醒总线，无需 Redis。现有轮询继续兜底。
- PostgreSQL 单独部署时保留数据库的提交后通知。
- 在 PostgreSQL 生产入口额外明确配置 `REDIS_URL` 和 `RUNDO_STATEBUS_NAMESPACE`，可用 Redis Pub/Sub 唤醒多个运行端。命名空间必须在共享同一 PostgreSQL 账本的一组运行端之间一致，并且不能与其他部署复用。非回环地址必须使用 `rediss:`。SQLite 入口拒绝这种共享配置，不会默默切库。
- Web 或 IM 的审批、取消都先写入同一账本。写入提交后，Redis 只发送空含义唤醒标记，不传任务、身份、密钥或输出。Redis 掉线或收到重复提示不改变审批与领取规则，运行端仍从同一个 PostgreSQL 账本轮询恢复。无节点、接单失败和协调信号丢失不是同一状态。

当前只交付了唤醒总线；Redis 不持有任务、审批、全局节点在线状态、跨进程锁或 KV。共享部署和调度围栏仍需独立实现和验收。回归使用 PGlite 和仿真 Redis 运输边界，未连真实 Redis/Postgres 集群。

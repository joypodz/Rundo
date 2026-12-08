# 可选 Redis 接单协调

默认不连接 Redis，SQLite 或可选 PostgreSQL 账本继续负责持久化的消息去重和回执。只有显式设置 `RUNDO_REDIS_INGRESS_URL` 和 `RUNDO_REDIS_INGRESS_NAMESPACE` 时，验签后的模拟 IM 入口才使用 Redis 对同一消息的并发尝试做短期协调。命名空间应由同一部署的实例共用，并与其他部署隔离。

Redis 键只含命名空间和消息范围的哈希。使用带过期时间的 `SET NX PX`，释放时核对自己的随机令牌，避免删除后来的租约。遇到正在接单、连接失败或不确定的 Redis 回执，返回 `503` 和 `Retry-After`；不会伪造任务 ID、改走其他路径，也不省略 SQL 的幂等检查。消息发送方应使用原事件重试，不生成新事件 ID。

Redis 地址仅支持加密连接，或无外部网络路径的本机回环明文。令牌、输入正文和数据库内容不写入 Redis。Web、CLI 和 VS Code 不经过这个门禁。

[回归测试](../test/redis-ingress.test.ts)使用模拟 Redis 命令、合成签名和内存 SQLite。真实 Redis、故障切换、跨进程调度和接单时延尚未验收。

## 可选状态提示

`RUNDO_REDIS_EVENTS_URL` 和 `RUNDO_REDIS_EVENTS_NAMESPACE` 独立启用 Redis Pub/Sub，默认不连接。状态提示只发布常量 `1`，不含用户、任务、正文、状态或游标。配置只允许 TLS 或明文本机回环，部署间使用不同命名空间。预览任务 API 的成功变更及 Mock 执行状态变化可发提示；不覆盖所有状态写入点。

已授权的任务状态流收到提示后只重新读 SQL，不改变访问范围、页大小、游标或原有最短回放间隔。空闲时仍定期轮询，Redis 掉线、丢提示或重复提示不丢已提交轨迹。发布和接收限频，关闭时清理等待及连接。测试使用合成 Redis 协议响应和 Mock 任务；不代表验收真实 Redis 或多实例部署。

# 本机 SQLite：备用指令备案（API）

**只批准原任务。备用 Agent 不会因为这张单据启动，现在和升级后都不会。** 只使用这张单据时，即使本机 Agent 以可核验的限流错误退出，现有接班流程最多创建一个请求独立审批的新任务。备用指令不会复制进该任务。这里没有自动换模型，也没有对应的 Web 按钮。

本功能不是默认开发配置。仅在使用私有 SQLite 入口、已分别登记主 Agent 和一个 `same-host-unrestricted` 备用 Agent，且已配置 `agent.handoffExitProof:true`、`agent.codexFailureSignal:"air-v1"` 和 `handoff.onRateLimit:"review"` 时，可再设置 `handoff.recordRateLimitConsent:true`。PostgreSQL 不支持此选项。两个可执行程序都以本机用户的实际权限运行，不是只读沙盒；本版本只支持主备双方的 Agent 默认模型。开发临时登录、设备租约、IM 审批都不能建立单据。

以下仅供需要验证此 API 的开发者。请求指向本机回环地址，使用正常的业主 Bearer 凭据。POST 需携带与当前服务完全相同的 `Origin`。不要将凭据或真实私密指令粘贴到共享文档。

1. 在正常任务详情中核对原任务正文，取得还在等待批准的任务 ID、`approval.id` 和 `approval.actionDigest`。只有本机直接 Web 原任务可用。
2. **预览，不启动。** 向 `/v1/runtime/tasks/:id/fallback-record/preview` POST `{approvalId, actionDigest, instruction}`，其中 `instruction` 是本次单独撰写并核对的完整备用指令。响应给出原任务绑定、两个 Agent 的登记修订、默认模型、实际权限、到期时间、原样指令及 `digest`。不包含旧 Agent 输出、产物、令牌或可执行文件路径。预览最多保留两分钟；未确认前重启须重新预览。
3. **批准原任务并备案。** 仅当预览完全匹配时，向同一路径前缀下的 `/confirm` POST `{"action":"approve-primary-and-record-only-v1","digest":"<步骤 2 的摘要>"}`。原任务可能随即执行；写单据与原任务批准在同一事务中。普通审批先发生则不能事后补录。相同单据重复确认只读回既有状态，不重新批准。
4. GET `/v1/runtime/tasks/:id/fallback-record` 只返回该业主自己的单据摘要和状态，不返回指令。向 `/v1/runtime/tasks/:id/fallback-record/revoke` POST `{"action":"revoke-record-only-v1","digest":"<单据摘要>"}` 可撤销备案；不撤销或取消已批准的原任务。撤销后重放确认不会恢复单据。

单据仅写入私有 SQLite 数据库，普通任务详情和列表都不导出该指令。没有打开这一选项时不建表、不挂载接口。关闭选项不会删除历史单据；重新开启后仍可按摘要撤销。真正的[一次性备用启动](sqlite-fallback-launch.md)使用单独的开关、首次审批动作与单据摘要，不能把这些 `record-only/v1` 记录解释为可执行授权。

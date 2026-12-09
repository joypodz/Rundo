# 本地 Git 任务回滚

[Master Spec](rundo-master-spec.md) 是需求基线，不是验收清单。本实现保留了快照与清晰确认的流程，但不执行其中的 `git reset --hard`。

在可信、独占的 macOS/Linux 本地 Git 工作区，从任务开始到封存期间不应有其他用户、工具或任务写入。工作区空闲时运行：

```sh
rundo rollback snapshot task-42
# 执行任务并等待写入完全结束。
rundo rollback seal task-42
rundo rollback preview task-42
rundo rollback apply task-42 --confirm <preview 返回的 confirmation>
```

预览列出受影响的文件。确认码绑定任务、工作区、HEAD、前后快照和补丁。封存后检测到分支提交变化、文件变化或新增暂存时会拒绝回滚。回滚不会移动 HEAD、改变暂存区或追加用户的 stash 记录。

当前只支持已跟踪普通文件的内容或执行位修改，包括二进制文件。未跟踪文件、新增/删除、符号链接、子模块、内容过滤器、合并冲突不在支持范围内。工作区仍有别的进程写入时，请不要使用。快照保存在工作树专用的本地 Git refs 中；不要镜像推送这些私有 refs。快照自动清理、Web 按钮和 IM `/rollback` 尚未接入。


## 本机 ACP 工作区自动采集（显式启用）

在受信任的本机 ACP 登记配置中设置 `agent.gitRollback: "exclusive-worktree"`。这个工作树必须专供 Rundo 单写者使用，不能同时由编辑器、另一个工具或手工 Git 命令写入。它不是操作系统级沙盒，不会阻止系统里的其他程序修改文件。默认不开启；普通仓库、远端插件运行器和真实多写者工作区不应启用。

开启后，已获授权的 ACP 任务在启动进程之前创建快照并占用该工作树的回滚锁。驱动退出、确认没有后台工作且结果通过校验并写入后，原执行任务才封存快照。用户仍要在相同工作树按任务 ID 运行 `preview` 和 `apply --confirm`。不自动应用回滚，也不把 Git 补丁或本地快照上传到服务端。

如果 ACP 完成状态不确定、进程中断或任务取消，快照不会封存，锁会保留。请先停止对应 Rundo 运行端，并确认 Agent 和它的后台进程均已停止。随后管理员可移除 `git rev-parse --git-path rundo-rollback.lock` 所指向的空目录，恢复新的任务；不应尝试封存这类不确定快照。已经确认完成但包含不支持变更的任务保持原业务结果，回滚预览则不可用。

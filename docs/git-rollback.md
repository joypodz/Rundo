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

当前只支持已跟踪普通文件的内容或执行位修改，包括二进制文件。未跟踪文件、新增/删除、符号链接、子模块、内容过滤器、合并冲突不在支持范围内。工作区仍有别的进程写入时，请不要使用。快照保存在工作树专用的本地 Git refs 中；不要镜像推送这些私有 refs。快照自动清理、任务启动/结束自动采集以及 Web 按钮和 IM `/rollback` 尚未接入。

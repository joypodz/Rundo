# Rundo V2.1 阶段 1

生产入口和测试入口将分离。云端只用合成数据、MSW 拦截和仿真 stdio，不启动真实 Agent、不登录；真实设备和渠道由仓库所有者本地验收。SQLite 保持默认，PostgreSQL 可选，Redis 不是启动依赖。

- HTTP 与 Codex 测试驱动、合成账户探针及关联 SSE 解析替身迁入 `tests/helpers`，不再由生产 Agent 驱动包导出。
- Vitest 单元和 Smoke 测试加入现有命令。迁移期间继续运行原有 Node 单测与回环 Smoke，不能用少数新用例替换原有覆盖。
- VS Code 已归入 `apps/vscode-extension`，保持原扩展 ID；未发布。

现有 Server、CLI 和 Web 演练入口仍含部分 Mock。完整生产构建、旧替身彻底迁移、共享核心扩展、真实 ACP SDK 驱动、独立 Daemon 及其隧道均未验收，不能标为完成。

Node 驱动目录已引入 ACP SDK 的显式 v2 入口，合成 stdio Smoke 验证握手、拒绝降级、拒绝进入未完成的权限交换和中止。该入口只初始化，不检查登录态，不创建会话，也未启用实际 Agent。

内存执行替身、合成 ACP 驱动和合成模型面板只由测试组合加载。默认 Server 应用不会注册该模型面板或返回它的标志；原 Web 模型面板测试与回环行为保留。其他内置演练入口仍需继续拆出。

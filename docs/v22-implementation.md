# Rundo V2.2 实施与验收

V2.2 是当前实施基线；[V2.1 验收矩阵](v21-validation.md) 仍记录已经验收的边界，不把模拟验收标成真实供应商联调。

| 路线 | 第一批落地 | 尚需完成 |
| --- | --- | --- |
| 1：去 Mock 与 Open Core | `@rundo/sdk` 版本化契约、Driver / Channel / SandboxProvider / AuthProvider 注册表；显式可信目录加载、独立检查与生产运行端的只读扩展清单 | SQLite 和 PostgreSQL 的独立入口可选一个固定版本的托管 Driver，其余注册类型尚未接线；继续收敛显式 preview 路径；原生 IPC 和真实 Agent 验收独立于合成测试 |
| 2：Web 工作台与逐步设置 | 沿用既有审批工作台；四个渐进设置分区可核对当前接入，并修改默认模式、视图和费用阈值 | Agent、设备和 IM 的可编辑配置以及浏览器接管 |
| 3：开放接入和执行 | 已有 SQLite 默认、PostgreSQL 可选、合成 IM 与沙盒边界；SQLite / PostgreSQL 均预留按租户、用户、工作区隔离的记忆表；两种数据库的 Web 根任务均支持可选规则注入，A2A 仅预留清单类型 | 真实 IM 卡片、Docker/E2B 生产调度、跨渠道的记忆注入、A2A 外部接入 |

## 管理员检查扩展

```sh
RUNDO_PLUGINS_DIR=/absolute/physical/directory \
  node apps/server/src/production-plugin-cli.ts --inspect-trusted
```

- 默认不读取目录。生产 SQLite 和 PostgreSQL 启动命令在显式配置相同环境变量后，会注册扩展并在所有者设置中显示名称；默认不会替换运行驱动或认证。检查命令会在当前用户权限下执行目录里由管理员明确部署的 `.mjs` 模块，适用于受信任的内网扩展，不是 JS 沙盒、签名验证或远程安装。Unix 下目录与入口必须归执行用户所有，不接受符号链接、组/全员可写入口或可被其他账号替换的父目录。不要把上传目录或工作区设为插件目录；模块的传递依赖也必须由管理员审核。
- `example.mjs` 默认导出 `{ id: 'example', apiVersion: 1, setup(context) { … } }`。注册项采用 `插件名:能力名`，不会覆盖内置名称。检查输出仅含已注册名称与类别，不会自动执行能力、改变身份验证或放行任务。
- 内网包可由运营方在自有薄包装项目中配置 npm 作用域路由并固定可信版本。内核不写入 `.npmrc`、不读取注册表密钥、不代装或发布 npm 包。现有 SDK 包保持 Monorepo 私有；正式的内网发布流程是独立交付项。

## 运行一个指定版本的托管 Driver

维护者可以用 SQLite 的独立启动入口，不影响默认 ACP：

```sh
RUNDO_PLUGINS_DIR=/absolute/physical/plugins \
  node apps/server/src/production-local-cli.ts --plugin-config /absolute/private/config.json
```

私有配置字段为 `directory`（已初始化所有者令牌的目录）、`tenant`、`owner`、`port`、`driver`（如 `example:runner`）、`entrySha256`（所选插件入口的 SHA-256）和 `deploymentRevision`。选择的 Driver 必须声明 `execution: 'hosted'`。入口哈希不匹配时不会执行模块。更新传递依赖或部署配置时请更改部署修订号，旧任务不会交给新版本，也不会自动迁移。

Web 提交仍须由所有者审批，后台写入执行声明后才发送获批内容。待审批、未归属和旧版本任务不发给插件；启动回执不明时不重新提交。终态回执在任务详情以纯文本展示。此入口未接 IM、工作区授权或真实第三方服务；仅管理员控制的插件可以在进程内执行。

PostgreSQL 入口同样支持 `--plugin-config`，把上述私有托管驱动配置放在 `local` 字段，并保留通常的 `postgres` 连接配置。托管任务不会使用本机目录授权。自动化验收使用 PGlite；没有用真实 PostgreSQL 服务或实际供应商账号联调。

### SQLite 与 PostgreSQL 工作区记忆

本地 ACP 的私有配置中显式设置 `"memories": true` 后，所有者可在 Web 的「主会话编排」手动维护最多四条规则。规则不从聊天或 Agent 输出自动提取，只作用于该身份和已登记工作区的新 Web 根任务。记录选择与任务审批内容在同一事务内冻结；规则删除后，既有任务和同一提交键的回执保持不变。规则不是工具权限，不会使任务跳过审批。默认、IM、子任务或托管插件入口不开启此功能。PostgreSQL 使用私有配置的 `local.memories` 开关，自动化验收使用 PGlite。

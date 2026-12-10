# Rundo v2.1 本地验收清单

这不是全功能已交付声明。先看 [实现与验收矩阵](v21-validation.md)，再逐项区分仿真、实际本机 Agent 与真实部署。

## 1. 先跑无账号回归

从私有仓库的待验提交开始，使用项目指定的 Node 和 pnpm 版本：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

不需要 Agent 或 PostgreSQL 账号。Vitest 运行单元及集成测试，回环使用合成协议对端。数据库回归覆盖 PGlite，不等于真实网络 PostgreSQL 驱动联调。优先按[快速开始](../README.md#快速开始)用统一开发入口；以下显式配置只用于独立验收。

## 2. 受控的本机 Agent

1. 在隔离的临时工作区内，用已安装且支持 ACP v2 的 Agent。先运行 `pnpm --filter @rundo/cli build`，用构建出的 `apps/cli/dist/rundo.mjs init` 初始化本机令牌。用 `agent catalog` 查看清单，用 `agent plan <name>` 查看安装建议；看到清单不代表已登录或已完成握手。
2. 把自己的配置保存在当前用户专有目录内，目录权限为 `0700`，配置与令牌文件为 `0600`。以下路径均为占位，替换为无符号链接的实际绝对路径。默认用 SQLite；不要写真实凭据到版本库。

```json
{
  "directory": "/absolute/private/rundo",
  "owner": "local-owner",
  "tenant": "local",
  "port": 0,
  "readApproval": true,
  "artifacts": true,
  "agent": {
    "workspace": "disposable-checkout",
    "root": "/absolute/checked/workspace",
    "executable": "/absolute/verified/agent-adapter",
    "args": [],
    "searchPath": ["/absolute/verified/tool-directory"]
  }
}
```

`searchPath` 可省略；它只接受显式登记、非组或全员可写的规范目录，不继承登录凭证或用户全局环境。配置和已安装适配器由本机操作者审核，不是操作系统沙盒。

3. 用 `node apps/server/src/production-local-cli.ts --config /absolute/private/config.json` 启动。打开它输出的回环地址下的 `/`，输入本机令牌，不要转发令牌或开放公网端口。
4. 验证任务提交后停在启动审批；批准后检查流式输出、实际耗时与 Agent 报告的上下文用量。只有已归属的结束、无后台工作以及输出证据同时具备，才应确认成功。拒绝读取、请求取消、同会话追加都要分别核对，不能把请求发出当成完成。
5. 用临时报告或无关源码验证只读导入、划词批注、按块接受变更和 `@` 文件引用。批注需要送进后续审批才能回传；接受 Diff 只保存新快照，不改工作区。

Slack、飞书或 Telegram 可分别在私有配置里显式登记安装和唯一操作者。入站只生成待审批任务；只有另行配置信息发送凭据且用户点击“仅向原渠道会话发送任务状态”时，才会向原线程发出终态。第一次结果不明时不要重复发。这里只为配置做好代码和合成验证，没有部署对外代理或设置真实账号。

## 3. 与这套验收分开

- 可选 PostgreSQL 真实部署另用独立的专用数据库与受验证的 TLS；不要把合成 PGlite 或无声回退写成真实验收。
- Windows Named Pipe 权限、原生 Unix 路径绑定、真实编辑器宿主、云浏览器接管、外部渠道与供应商分别实测。若没有这些运行环境，标记未验，不用替身冒充。
- 失败记录附提交号、平台、命令和可公开的错误摘要，删掉令牌、配置、提示词、绝对路径和供应商凭证。
### 本机任务时限

另可选配[同一运行的已批准追加轮数上限](local-acp-followup-limit.md)，并非 Agent 内部工具或金额的硬限。

已批准的 ACP 会话默认最多运行 30 分钟。管理员可在私有 `server.json` 的 `agent.maxRunMinutes` 中设定 1–480 分钟；网页和渠道消息不能改写该值。握手、建会话和首次提交确认仍共用最多 30 秒；后续追加消息另有提交确认时限。退出浏览器不取消任务，停止本机运行端或吊销工作区授权仍会停止关联执行。超过时限不会被记成成功，也不会自动重跑。

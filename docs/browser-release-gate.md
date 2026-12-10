# 双入口浏览器发布门禁

日常开发仍用 `pnpm dev`。下面是发布验收，不是新开发入口：在同一个干净源码快照上，用同一套 Chromium 操作验证两个用户路径，避免只测 HTTP 或只在源码启动成功。

| 路径 | 测什么 |
| --- | --- |
| 源码开发 | 全新私有 HOME 中只预装本地合成 ACP，执行根脚本 `pnpm dev`。自动探测后，用一次性链接打开 `/chat`，确认地址栏不保留凭证。 |
| 已构建 CLI | 用该树生成的 `apps/cli/dist/rundo.mjs init --web-codex` 登记独立工作区，再运行 `up --web`，在页面正常登录。验证的是 checkout 中的构建版 CLI 和随仓库提供的服务端，不是脱离仓库的独立 Web 分发包。 |

两条路径都使用真实页面、真实回环 HTTP、SQLite 和 stdio 子进程。浏览器先发普通问答，再明确委派带唯一编号的任务；两步均不得启动适配器。点击批准后，必须仅启动一次，且 ACP 提示文本、幂等键和浏览器可见的回执能对应刚创建的任务。刷新、重新选中任务与查看原回执均不得创建新任务或重发提示。

## 对指定树执行

使用支持 Chromium 沙箱的非 root Linux runner。预先独立核验本地 `playwright-core@1.62.0` 工具目录与 Chromium 可执行文件，固定受信发布清单中的**可执行文件** SHA-256（不是安装包 SHA-256；不要在门禁中从待验证的文件反算期望值）。本门禁不安装浏览器，也不会退化为无沙箱或纯 HTTP 模式。

```sh
bash scripts/verify-clean-preview.sh --release \
  --tree "$(git rev-parse 'HEAD^{tree}')" \
  --playwright-root "$PLAYWRIGHT_TOOLS" \
  --browser "$CHROMIUM_EXECUTABLE" \
  --browser-sha256 "$CHROMIUM_SHA256"
```

离线 runner 还可传 `--offline --store-dir /绝对/缓存 --cache-dir /绝对/元数据`。三个浏览器参数必须成组传入；缺少部分参数、浏览器摘要不符、沙箱不可用、任一路径失败均返回非零。`--release` 模式省略全部工具输入也会立即失败。普通无浏览器校验会明确打印 **NOT RUN**，不得当作双入口发布已验收。发布任务应固定并传入这三个输入，保留两条路径与最终 PASS 的输出。只调试浏览器门禁时，可在 `pnpm build` 后用相同三个参数运行 `node scripts/proof-browser-entries.mjs`。

凭证仅存在于各自的临时目录或标签页中；日志不包含访问链接或令牌。这个门禁不验证任何真实厂商账号、模型响应质量、macOS 或 Windows。

# Rundo · 本机预览版

在 macOS 或 Linux 上使用 Node.js 24.4 以上版本和已登录的本机 Codex。确认离线包的来源和 SHA-256 后，运行下列命令。

```sh
npm install --global --ignore-scripts /绝对路径/rundo-cli-0.1.0-preview.1.tgz
rundo
```

首次启动会显示本机程序、拟新建的独立工作区和数据目录。按 `y` 确认，或直接回车取消。以后运行 `rundo` 打开聊天页。建议先用「只回复 OK」核对执行对象和内容，点「批准执行」。输入框的「请求审批」可以调整本次启动的审批方式。附加资料、规则、追问和执行时的权限请求各自核对。Agent 可按已有权限操作本机。运行 `rundo doctor` 只检查配置与路径，不检查登录。

- 右上角「活动」集中显示后台任务。点一项看概览，点返回继续浏览，原对话仍接收回复。需要核对申请、查看历史回复或打开工作台时，在该任务中选择对应操作。
- 输入 `/status` 看已载入的任务，输入 `/inbox` 查看已接入渠道的待办。接入钉钉后，私聊和允许的群在「活动」里分别显示，群只回传状态。默认不连接新渠道。
- `rundo --no-open` 在交互终端显示一次性链接。`o` 重新打开，`l` 生成新链接，`d` 手动配对或断开，`t` 确认首次 Codex 插件信任，`x` 撤销当前工作区信任，`q` 退出。首次确认前请核对插件和终端显示的指纹。插件自动连接不会自动批准执行。
- 使用 OpenAI 默认服务且 WebSocket 反复重连时，默认向导登记可试 `rundo --codex-https`。该选项为本次启动设置独立的 OpenAI provider，登录由 Codex 在建立会话时核验。自定义网关、地址或企业路由请保留原方式。移除选项再启动即可恢复默认。切换传输方式前请先核对在途任务，旧启动批准不能跨登记版本沿用。
- `rundo setup --workspace /独立工作区绝对路径` 显式登记已有目录，可加 `--codex-path /程序绝对路径`。默认不使用当前目录。工作区是程序的起始目录，访问范围取决于本机 Codex 权限与配置。
- `rundo try --codex` 使用临时目录。`rundo start` 启动已有登记。`rundo help admin` 查看高级命令。
- 本机程序或 Rundo 更新后若自检提示，请退出旧进程并运行 `rundo setup --refresh`。核对程序后才确认，原账本保留。
- 用 `npm uninstall --global @rundo/cli` 移除本次全局安装。默认数据目录 `~/.rundo` 和工作区需自行保留或备份，卸载不删除它们。

这是本机安装包，尚未发布到 npm。适配器来自 @agentclientprotocol/codex-acp，许可及组件清单见 THIRD_PARTY_NOTICES.txt。包不附带 Codex，不代办登录。

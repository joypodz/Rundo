// The proof uses invented examples and a deterministic, tool-free ACP peer.
export const turns=[
  ['给「沿途」摄影展写两句入口导语。主题是城市散步，语气轻松。',[
    '沿途，是一场没有规定路线的城市散步。',
    '跟着镜头慢慢走。转角的光、等车的人、窗台上的小花，都值得你为它们停一会儿。'
  ].join('\n\n')],
  ['周六的摄影展有三个环节，14 点集合、15 点导览、16 点自由交流。整理成现场提示。',[
    '**周六 · 沿途摄影展**',
    '14:00　入口集合，领取散步地图\n15:00　从第一组照片开始导览\n16:00　自由交流，分享你喜欢的街角',
    '如果只想自己看看，也欢迎随时加入。'
  ].join('\n\n')],
  ['为摄影展小站准备一份本地预览指南，使用 pnpm，端口 4173。',[
    '在项目目录安装依赖，然后启动预览。',
    '```bash\npnpm install --frozen-lockfile\npnpm dev --host 127.0.0.1 --port 4173\n```',
    '用浏览器打开 `http://127.0.0.1:4173`。预览仅在本机可见，用 `Control + C` 可以停止服务。'
  ].join('\n\n')],
  ['整理一份开展前的最后检查清单，控制在三项。',[
    '**入口**　确认路标从街角就能看见，无障碍通道保持畅通。',
    '**现场**　按导览路线走一遍，核对每张作品的标题和署名。',
    '**线上**　用手机打开预约页面，确认日期、地点和入场方式。'
  ].join('\n\n')],
  ['把「欢迎来看看」改得更有画面感，用在摄影展的邀请卡上。','周六，来「沿途」走走。我们把散落在城市里的小片刻，挂在了一起。']
]
export const literal='## 核对 **原文** 和 `边界`\n<img src="https://example.invalid/demo">'
export const tricky=[
  '## 核对原文',
  '保留 **原文** 与 `行内代码`。<img src="https://example.invalid/demo">',
  '[链接](https://example.invalid/) <script>throw Error("no")</script>',
  '```html\n<div id="fixture">只作文字展示</div>\n```'
].join('\n\n')
export const broken='未闭合的围栏\n```text\n**正文** 和 `代码`'

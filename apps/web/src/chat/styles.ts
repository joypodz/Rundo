export const agentChatCss=`
:root{
  color-scheme:light dark;
  --ink:light-dark(#25242d,#f7f6f9);--sub:light-dark(#62606f,#b8b6c2);
  --paper:light-dark(#fdfdfe,#18181a);--rail:light-dark(#f4f4f7,#252527);
  --sheet:light-dark(#fff,#2a2a2d);--line:light-dark(#e4e3e9,#414144);
  --purple:light-dark(#6140ae,#c6b3ff);--on:light-dark(#fff,#271741);
  --mine:light-dark(#6b4ac7,#7451d5);--answer:light-dark(#f1f1f5,#29292c);
  --bar:light-dark(#fff,#353538);--warning:light-dark(#934817,#ffb16a);
  --wash:light-dark(#efeafb,#3b3551);--ok:light-dark(#166845,#81d5ad);
  --danger:light-dark(#ac3544,#ffa9b4);--soft:light-dark(#64588310,#d9ceff12);
  --shadow:0 8px 28px -13px light-dark(#36225821,#0006),0 2px 5px light-dark(#24153308,#0002);
  --rail-width:min(292px,86vw);--gutter:clamp(16px,4vw,42px);--pane:clamp(326px,23vw,398px);
  --header:62px;
  font:15px/1.58 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif
}
:root[data-theme=light]{color-scheme:light}
:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;height:100dvh;background:var(--paper);color:var(--ink);overflow:hidden;-webkit-font-smoothing:antialiased}
h1,h2,h3,p{margin:0}a{color:var(--purple);text-decoration:none}
button,input,textarea,select{font:inherit;color:inherit;border:0;background:transparent;min-width:0}
button,input,select,textarea,summary,a{outline-offset:3px}
:focus-visible{outline:2px solid var(--purple)}
button,summary{cursor:pointer;font-size:.92rem}
button{border:1px solid var(--line);border-radius:11px;min-height:36px;padding:7px 13px;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:background-color .15s,transform .15s}
button:hover:enabled,.rail-item:hover,summary:hover{background:var(--soft)}
button:active:enabled{transform:scale(.978)}
button:disabled{cursor:default;opacity:.55}
button.primary,.field button,#chat-send,.actions button:first-child{
  background:var(--purple);color:var(--on);border-color:transparent;font-weight:520
}
button.primary:hover:enabled,.field button:hover:enabled,#chat-send:hover:enabled,.actions button:first-child:hover:enabled{background:color-mix(in srgb,var(--purple) 86%,var(--ink))}
button.danger{color:var(--danger)}
.icon-button{border:0;padding:8px;color:var(--sub);flex:none;min-width:36px}
.glyph{width:17px;height:17px;flex:none}
.rundo-mark{width:25px;height:25px;display:block;color:var(--purple)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.rail{display:flex;flex-direction:column;gap:12px;padding:16px 13px 14px;background:var(--rail);border-right:1px solid var(--line);min-width:0;min-height:0;height:100dvh}
.rail-top,.rail-foot,.brand,.rail-item,.header-title,.header-actions,main>header,.tools,.sheet-head,.sheet-foot,#chat-suggestions,.actions,.card-actions,.title-line{display:flex;align-items:center}
.rail-top{justify-content:space-between;padding-left:7px;margin-bottom:8px}
.brand{gap:7px;font-size:1.22rem;font-weight:640;letter-spacing:-.045em}
.rail-item{width:100%;gap:10px;justify-content:flex-start;font-size:.94rem;color:var(--ink);border:0;padding:9px 11px;border-radius:11px}
.rail-item .glyph{color:var(--sub)}
.rail-item.new{color:var(--ink);background:var(--sheet);border:1px solid var(--line);font-weight:520;box-shadow:0 1px 2px #221a3106}
.rail-item.new .glyph{color:var(--purple)}
.rail-item.new:hover:enabled{border-color:color-mix(in srgb,var(--purple) 36%,var(--line));background:var(--sheet)}
.rail:has(#chat-pages:not([hidden])){overflow-y:auto;overscroll-behavior:contain}
#chat-pages{margin:-6px 0 0}
#chat-pages span.ext-glyph{display:grid;place-items:center;width:17px;flex:none;font-size:1.22rem;line-height:1}
#chat-pages span:nth-child(2){min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#chat-pages small{margin-left:auto;flex:none;color:var(--sub);font-size:.76rem}
.rail:has(#chat-pages:not([hidden])) #chat-history{min-height:96px;margin-top:0}
.rail:has(#chat-pages:not([hidden])) #chat-history:not([open]){min-height:36px}
.rail-bottom{margin-top:auto;padding-top:8px;border-top:1px solid var(--line)}
.rail-bottom .rail-item{font-size:.89rem;color:var(--sub)}
.rail-foot{gap:4px;justify-content:space-between}
#chat-history:has(ol:empty){display:none}
#chat-history{overflow:auto;min-height:0;margin-top:8px;scrollbar-width:thin}
#chat-history summary{display:flex;gap:6px;align-items:center;padding:6px 10px;border-radius:8px;color:var(--sub);font-size:.85rem}
#chat-history:not([open]) .glyph{transform:rotate(-90deg)}
.rail ol{list-style:none;padding:0;margin:5px 0}
.rail li{margin:2px 0}
.rail li button{align-items:flex-start;flex-direction:column;gap:2px;width:100%;white-space:nowrap;text-align:left;border:0;padding:9px 10px;overflow:hidden}
.rail li button span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rail li button small{font-size:.8rem;color:var(--sub)}
.rail li button[aria-current="true"]{background:var(--sheet);box-shadow:0 1px 4px #32144808}
.workspace-link .glyph:last-child{margin-left:auto;width:14px}
.rail{width:var(--rail-width);position:fixed;left:0;inset-block:0;z-index:8;visibility:hidden;overflow-y:auto;overscroll-behavior:contain}
#chat-shade{display:none}
body.nav-open .rail{visibility:visible;animation:rail .16s ease-out}
body.nav-open #chat-shade{display:block;position:fixed;inset:0;background:#130f1f41;z-index:7}
@keyframes rail{from{transform:translateX(-12px);opacity:0}}
main{min-width:0;min-height:0;height:100dvh;display:flex;flex-direction:column}
main>header{padding:8px clamp(10px,1.5vw,24px) 6px;justify-content:space-between;gap:8px;height:var(--header);position:relative;flex:none;z-index:5}
.header-title,.header-actions{gap:3px;min-width:0}
.header-actions{flex:none}
.header-title button,.header-actions>button,#chat-options{border-radius:50%;color:var(--ink);width:40px;height:40px;padding:0}
#chat-home{flex:none}
@media(min-width:640px){
  #chat-home{width:auto;padding-inline:10px;border-radius:20px;font-size:.9rem}
}
@media(max-width:639px){#chat-home span{display:none}}
main>header .glyph{width:19px;height:19px}
.tag{font-size:.78rem;letter-spacing:.01em;color:var(--sub);margin-left:5px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#chat-activity{border:0;border-radius:20px;display:inline-flex;align-items:center;width:auto;white-space:nowrap;gap:7px;padding-inline:10px;position:relative}
#chat-activity[aria-expanded="true"],#chat-destination[open]>summary{background:var(--answer)}
#chat-activity[aria-expanded="true"] .glyph{color:var(--purple)}
#chat-avatar{position:absolute;top:5px;left:50%;transform:translateX(-50%);border:0;border-radius:18px;flex-direction:column;gap:0;padding:0;min-width:62px;z-index:1}
#chat-avatar:active:enabled{transform:translateX(-50%) scale(.97)}
#chat-avatar:hover:enabled{background:transparent}
#chat-avatar .rundo-mark{width:39px;height:39px;border-radius:48% 52% 50% 42%;padding:7px 5px 7px 8px;background:var(--wash);box-shadow:0 2px 8px #473a7d0a;transition:transform .18s}
#chat-avatar:hover .rundo-mark{transform:translateY(-1px) rotate(-5deg)}
#chat-avatar span{font-weight:560;font-size:.85rem;line-height:1.5;letter-spacing:-.01em;border-radius:16px;background:var(--paper);padding:1px 9px}
#chat-progress-link{flex:none}
#chat-progress-items{display:grid;gap:8px}
#chat-progress-items .timings{display:flex;flex-wrap:wrap;gap:10px 0;margin:3px 0 2px}
.timings>div{flex:1 0 5.3rem;text-align:center}
.timings>div+div{border-left:1px solid var(--line)}
.timings dt{font-size:.82rem;color:var(--sub)}
.timings dd{margin:2px 0 0;font-weight:560;font-variant-numeric:tabular-nums}
#chat-progress-items ol{list-style:none;padding:0 4px;margin:10px 0}
#chat-progress-items li{padding:0 0 18px 18px;border-left:1px solid var(--line);position:relative}
#chat-progress-items li::before{position:absolute;content:"";left:-4px;top:9px;width:7px;height:7px;border-radius:100%;background:var(--purple)}
#chat-progress-items li:last-child{border-color:transparent}
#chat-progress-items time{display:block;font-size:.8rem;color:var(--sub)}
#chat-input-form{margin-top:18px}
#chat-input-text{max-height:25dvh}
.supplement-field{display:grid;gap:6px}
.supplement-field>div{display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap}
#chat-input-copy{color:var(--purple);font-size:.83rem;min-height:32px;padding:5px 7px}
#chat-progress-items .actions{gap:7px}
#chat-progress-items .pill{justify-self:start}
#chat-progress-items .summary{padding:12px;background:var(--rail);border-radius:12px}
.task-buttons{display:flex;flex-wrap:wrap;align-items:center;margin-top:6px}
.task-buttons button{font-size:.86rem;padding-inline:10px}
.task-buttons .disclosure{color:var(--purple);border:0}
#chat-context:has(#chat-run:not([hidden])){display:flex;flex-wrap:wrap;align-items:center;gap:0 8px;margin-bottom:5px}
#chat-context:has(#chat-run:not([hidden])) #chat-status{margin-block:0}
#chat-run{flex:1 0 auto;max-width:100%;gap:4px;margin:0;justify-content:flex-end}
#chat-run .phase{margin:0 auto 0 4px;font-size:.84rem;color:var(--sub)}
#chat-run .running::before{display:inline-block;content:"";width:7px;height:7px;border-radius:50%;margin-right:6px;background:var(--ok)}
#chat-run button{border-color:transparent;padding:6px 9px}
#chat-run .stop::before{display:inline-block;content:"";width:9px;height:9px;border-radius:2px;background:currentColor}
#chat-run .stop:hover:enabled{color:var(--danger);background:color-mix(in srgb,var(--danger) 8%,transparent)}
.reply-review{display:flex;flex-wrap:wrap;gap:2px;align-items:center;margin:5px 0 0}
.reply-review button{font-size:.86rem;color:var(--sub);border-color:transparent;padding-inline:9px}
.reply-review button[aria-pressed="true"]{background:var(--wash);color:var(--purple);font-weight:600}
.reply-review .sub{margin-inline:5px}
.reply-review .copy-reply,.reply-review .opinion,.reply-review .quote-reply{position:relative;width:36px;min-height:36px;padding:0;margin:0}
.reply-review .copy-reply{order:-2}
.reply-review .quote-reply{order:-1}
.reply-review .needs_changes .glyph{transform:rotate(180deg)}
.copy-reply::before,.copy-reply::after{content:"";position:absolute;border:1.5px solid currentColor;border-radius:3px;width:10px;height:10px}
.copy-reply::before{transform:translate(-2px,-2px);clip-path:polygon(0 0,100% 0,100% 22%,24% 22%,24% 100%,0 100%)}
.copy-reply::after{transform:translate(2px,2px)}
.bubble [role="status"].working::before{content:"";display:inline-flex;width:7px;height:7px;background:var(--ok);margin-right:8px;border-radius:50%;animation:pulse 1.5s ease-in-out infinite alternate}
@keyframes pulse{from{opacity:.45}to{opacity:1}}
#chat-badge,.pill{display:inline-flex;align-items:center;gap:5px;font-size:.8rem;line-height:1.6;padding:2px 8px;color:var(--purple);background:var(--wash);border-radius:99px}
#chat-badge{min-width:20px;justify-content:center;font-weight:520}
.stage{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column;scrollbar-width:thin;scroll-padding-bottom:195px}
.flow,.dock{flex:none;min-width:0;width:min(100%,calc(746px + var(--gutter)*2));margin-inline:auto;padding-inline:var(--gutter)}
.stage[data-empty="true"] .flow{margin-top:auto}
.stage[data-empty="true"] .dock{margin-bottom:auto;padding-bottom:clamp(15px,9vh,100px)}
.stage[data-empty="false"]{mask-image:linear-gradient(transparent,#000 25px)}
.stage[data-empty="false"] .flow{flex:1}
#chat-current{scroll-margin-top:28px}
.stage[data-empty="false"] .dock{position:sticky;bottom:0;background:linear-gradient(transparent,var(--paper) 13px);padding-top:12px;z-index:2}
.dock{padding-bottom:max(12px,env(safe-area-inset-bottom))}
#chat-latest{position:absolute;left:calc(50% - 19px);top:-32px;width:38px;height:38px;padding:0;border-radius:50%;box-shadow:var(--shadow);background:var(--sheet)}
#chat-latest:hover{background:var(--wash)}
#chat-latest .glyph{transform:rotate(135deg);width:20px;height:20px}
#chat-welcome{text-align:center;padding:14px 0 26px}
.mark{position:relative;display:grid;place-items:center;width:91px;height:72px;color:var(--purple);margin:0 auto 14px}
.mark .orbit{position:absolute;inset:0;width:100%;height:100%}
.mark .rundo-mark{width:40px;height:40px;transform:translateX(2px)}
#chat-welcome h2{font-weight:600;letter-spacing:-.048em;font-size:clamp(1.72rem,3vw,2.12rem);line-height:1.35}
#chat-intro{color:var(--sub);margin-top:10px;font-size:.94rem}
#chat-connect{max-width:414px;margin:12px auto 10px;background:var(--sheet);border:1px solid var(--line);border-radius:19px;padding:18px;box-shadow:var(--shadow)}
#chat-connect label{font-size:.9rem;font-weight:520}
.field{display:flex;gap:8px;margin-top:9px}.field input{flex:1}
.field input,.sheet input,.sheet textarea,.sheet select{background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.compose-box{padding:13px 8px 7px;background:var(--bar);border-radius:23px;border:1px solid color-mix(in srgb,var(--line) 95%,var(--ink));box-shadow:var(--shadow);transition:border-color .14s ease}
.compose-box:focus-within{border-color:color-mix(in srgb,var(--purple) 32%,var(--line))}
#chat-message{display:block;width:100%;min-height:43px;max-height:27dvh;field-sizing:content;resize:none;font:inherit;font-size:1.06rem;line-height:1.55;outline:none;scrollbar-width:thin;padding:0 9px 4px;margin:0}
#chat-message::placeholder,input::placeholder,textarea::placeholder{color:var(--sub);opacity:1}
.tools{align-items:center;gap:3px;min-width:0;margin-top:7px}
#chat-draft-context,#chat-files{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
#chat-draft-context{margin:0 6px 10px;max-height:18dvh;overflow:auto}
#chat-task-chip,#chat-files>div{display:flex;align-items:center;border-radius:11px;background:var(--soft);max-width:100%;min-width:0}
#chat-task-chip{color:var(--purple);background:var(--wash)}
#chat-task-chip button,#chat-files button{border:0;min-height:32px;padding:4px 9px;font-size:.86rem;color:inherit}
#chat-task-edit,#chat-files button:first-child{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
#chat-task-clear .glyph{width:14px;height:14px}
#chat-task-clear,#chat-files button:last-child{flex:none;min-width:32px}
#chat-files button:last-child{font-size:1.05rem}
#chat-draft-context button:focus-visible{outline-offset:-2px}
#chat-commands,#chat-send,#chat-stop{flex:none;width:36px;min-height:36px;height:36px;padding:0;border-radius:50%}
#chat-commands{color:var(--ink)}
#chat-commands .glyph,#chat-send .glyph{width:21px;height:21px;stroke-width:2}
#chat-stop{color:var(--paper);background:var(--ink);border:0}
#chat-stop span{width:11px;height:11px;border-radius:2.5px;background:currentColor}
#chat-stop:hover:enabled{color:var(--paper);background:var(--danger)}
#chat-run.composer-stop .stop{display:none}
#chat-mode,#chat-executor{display:inline-flex;align-items:center;gap:5px;min-height:34px;padding:0 9px;border:0;border-radius:17px;font-size:.88rem;color:var(--sub);background:transparent;white-space:nowrap}
#chat-mode{flex:none;margin-right:auto;padding-inline:7px;font-size:.92rem}
#chat-executor{font-size:.94rem}
#chat-effort-name{color:var(--purple);min-width:0;max-width:5.5em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0}
#chat-mode[data-mode="full"],#chat-full-access:enabled :is(span,strong),#chat-full-access:enabled>.glyph:first-child{color:var(--warning)}
#chat-mode[data-mode="full"]::after{content:"· 本次";font-size:.82rem}
#chat-thread button.confirm-full{background:light-dark(#a1400f,#ffaf78);color:light-dark(#fff,#381602)}
#chat-send:enabled{background:light-dark(#2065cd,#3267c4);color:white;transition:transform .15s}
#chat-send:enabled:hover{background:light-dark(#1654b5,#3b78dc)}
#chat-executor{min-width:0;max-width:60%;margin-left:auto;color:var(--ink)}
#chat-executor-name{min-width:0;overflow:hidden;text-overflow:ellipsis}
#chat-mode:hover:enabled,#chat-executor:hover:enabled{background:color-mix(in srgb,var(--ink) 8%,transparent)}
.tools :is(#chat-executor,#chat-mode,#chat-commands)[aria-expanded="true"]{background:color-mix(in srgb,var(--ink) 9%,transparent)}
#chat-mode[hidden]~#chat-executor[hidden]~button{margin-left:auto}
.composer-menu{position:fixed;inset:auto;z-index:12;overscroll-behavior:contain;background:var(--sheet);color:var(--ink);width:349px;border:1px solid var(--line);border-radius:19px;margin:0;padding:7px;box-shadow:0 12px 46px #17112424,0 2px 6px #1711240a;overflow:auto;overflow-wrap:anywhere}
.composer-menu .menu-title{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 5px 0 10px}
.menu-title h2{margin:0;font-size:.86rem;color:var(--sub);font-weight:530}
.menu-title button{border:0;font-size:.82rem;min-height:31px;color:var(--sub);padding:4px 6px}
#chat-mode-more{text-decoration:underline;text-underline-offset:3px}
#chat-mode-more[aria-expanded="true"]{color:var(--purple)}
#chat-executor-close .glyph{width:16px;height:16px}
.mode-option{display:grid;grid-template-columns:19px minmax(0,1fr) 18px;align-items:center;gap:10px;text-align:left;width:100%;padding:9px 11px;border:0;border-radius:12px;background:transparent}
.mode-option span{color:var(--sub);font-size:.83rem;line-height:1.45}
.mode-option strong{display:block;font-weight:580;color:var(--ink);font-size:.94rem;line-height:1.55}
.composer-menu .mode-option[aria-pressed="true"]{background:transparent;color:var(--ink)}
.composer-menu .mode-option:hover:enabled{background:var(--soft)}
.mode-option:disabled .glyph,.mode-option:disabled strong{color:var(--sub)}
.mode-option[aria-pressed="false"] .glyph:last-child{visibility:hidden}
.mode-option .glyph{width:18px;height:18px}
.mode-option .glyph:last-child{color:var(--purple);stroke-width:2}
.menu-note{border-top:1px solid var(--line);padding:9px 5px 4px;margin:5px;color:var(--sub);font-size:.8rem;line-height:1.5}
#chat-permissions-scope{font-weight:520;color:var(--ink)}
#chat-permissions-details{margin-top:6px}
#chat-add{padding:8px;border-radius:17px}
#chat-add h2{font-size:.86rem;font-weight:550;color:var(--sub);margin:7px 10px 3px}
#chat-add button,#chat-add label{width:100%;text-align:left;display:flex;justify-content:flex-start;align-items:center;gap:9px;padding:8px 10px;font-size:.96rem;line-height:1.35;min-height:38px;color:var(--ink);border:0;border-radius:10px}
#chat-add .glyph{color:var(--sub);width:18px;height:18px}
#chat-add label{cursor:pointer}
#chat-add input{accent-color:var(--purple);flex:none}
#chat-add small{color:var(--sub);font-size:.86rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#chat-add pre{white-space:pre-wrap;font:inherit;padding:8px 10px;overflow-wrap:anywhere;user-select:text}
#chat-add .sub{padding:4px 10px}
#chat-add #chat-suggestions,#chat-add #chat-pins{display:block;margin:0}
#chat-add :is(label,button):hover{background:var(--soft)}
#chat-executor-pill{width:256px;padding:5px;font-size:.88rem;border-radius:17px;scrollbar-width:thin;background:color-mix(in srgb,var(--sheet) 96%,transparent);backdrop-filter:blur(18px)}
#chat-executor-pill[data-page=quick]{padding:7px 12px 9px}
#chat-executor-pill .menu-title{padding:0 3px 2px;justify-content:flex-start;color:var(--sub)}
#chat-executor-pill .menu-title h2{font-size:.85rem;color:var(--sub);font-weight:550}
#chat-executor-pill[data-page=quick] .menu-title{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}
#chat-executor-pill[data-page=quick] .menu-title button{display:none}
#chat-executor-close{margin-left:auto}
#chat-quick{text-align:center}
.quick-level{display:grid;align-items:center;grid-template-columns:28px 1fr 28px;height:24px}
#chat-quick-level{color:var(--purple);font-size:1rem;line-height:1.3;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#chat-quick button,#chat-model-list button{border:0;border-radius:10px;padding:5px 8px;min-height:30px;text-align:left}
#chat-quick button{color:var(--sub);font-size:.89rem}
#chat-quick .quick-level button{width:28px;height:28px;min-height:28px;padding:4px;margin-top:-3px}
#chat-quick button .glyph,#chat-model-list button .glyph{width:16px;height:16px}
#chat-quick #chat-fast[aria-pressed=true]{color:var(--purple);background:var(--wash)}
#chat-fast[aria-pressed=true] .glyph{fill:currentColor}
#chat-executor.fast:before{content:"ϟ";font-size:1.1rem;color:var(--purple)}
#chat-quick #chat-choose-model{display:flex;width:fit-content;max-width:100%;margin:0 auto 7px;padding:0 5px;min-height:20px;line-height:1.4;gap:1px}
.more-models span{min-width:0;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;font-size:.86rem}
#chat-quick .more-models .glyph,#chat-worker-model .glyph{transform:rotate(-90deg);flex:none;width:13px;height:13px}
#chat-quick #chat-fast-note{font-size:.78rem;margin:6px 0 0}
#chat-acp-efforts{display:flex;align-items:center;flex-wrap:nowrap;gap:4px;margin:0;height:28px}
.reasoning-strip{position:relative;flex:auto;height:24px;min-width:0;isolation:isolate}
.reasoning-strip:before,.reasoning-strip:after{content:"";position:absolute;inset:0;border-radius:20px;pointer-events:none}
.reasoning-strip:before{background:linear-gradient(90deg,#39216e 0%,#7351ac 42%,#523080 98%) left/var(--level) 100% no-repeat,light-dark(#e6dff4,#484052);box-shadow:inset 0 0 0 1px #a48bc327}
.reasoning-strip:after{background:radial-gradient(circle at 9px 9px,#ffffff99 0 1.25px,transparent 1.8px) 0 0/53px 25px,radial-gradient(circle at 20px 16px,#fff8 0 1px,transparent 1.5px) 0 0/36px 24px,radial-gradient(circle at 27px 11px,#fff9 0 .75px,transparent 1.3px) 0 8px/31px 22px,radial-gradient(circle at 10px 4px,#fff8 0 .8px,transparent 1.2px) 0 0/43px 20px;clip-path:inset(0 calc(100% - var(--level)) 0 0);z-index:0}
#chat-acp-efforts input[type=range]{position:relative;z-index:1;display:block;min-width:0;width:100%;height:30px;cursor:pointer;appearance:none;background:transparent;margin:-3px 0 0;padding:0;border-radius:20px;touch-action:pan-y}
#chat-acp-efforts input[type=range]::-webkit-slider-thumb{appearance:none;background:white;border:1px solid #ad97c733;width:28px;height:28px;border-radius:50%;box-shadow:0 1px 5px #17112242}
#chat-acp-efforts input[type=range]::-moz-range-thumb{background:white;border:1px solid #ad97c733;width:27px;height:27px;border-radius:50%}
#chat-quick .persistent-toggle{min-height:28px;height:28px;width:28px;flex:none;padding:0;border-radius:50%;color:var(--purple);font:22px/1 sans-serif;text-align:center}
#chat-acp-efforts.persistent{gap:0}
#chat-acp-efforts.persistent .reasoning-strip{margin-right:-14px}
#chat-acp-efforts.persistent input[type=range]{visibility:hidden}
#chat-quick .persistent-toggle[aria-pressed=true]{color:#593498;background:white;position:relative;box-shadow:0 1px 4px #25163533}
#chat-effort-missing,#chat-acp-status{color:var(--sub);text-align:center;font-size:.81rem;padding:3px 6px 2px}
#chat-executor-status:empty,#chat-acp-status:empty{display:none}
#chat-executor-status{font-size:.8rem;margin:3px 7px}
#chat-model-list>button{width:100%;justify-content:flex-start}
#chat-model-list button{overflow-wrap:anywhere}
#chat-model-list button::after{flex:none}
#chat-model-list #chat-main-model{font-size:.86rem}
#chat-model-list #chat-worker-model{margin-top:6px}
#chat-worker-model span{color:var(--sub);white-space:nowrap;max-width:53%;overflow:hidden;text-overflow:ellipsis;margin-left:auto}
#chat-model-list .acp-models,#chat-model-list .agent-options{display:block;margin:0}
#chat-model-list #chat-acp{border-top:0;padding:0;margin:0}
#chat-model-list #chat-acp button,#chat-model-list .agent-options button{width:100%;margin:0;justify-content:flex-start;min-height:29px;font-size:.92rem;padding:4px 8px;line-height:1.46}
#chat-model-list #chat-acp button[aria-pressed=true],#chat-model-list .agent-options button[aria-pressed=true]{color:var(--ink);background:transparent}
#chat-model-list #chat-acp button:hover:enabled,#chat-model-list .agent-options button:hover:enabled{background:color-mix(in srgb,var(--ink) 9%,transparent)}
#chat-model-list #chat-acp button[aria-pressed=true]::after,#chat-model-list .agent-options button[aria-pressed=true]::after,#chat-main-model[aria-pressed=true]::after{content:"";width:6px;height:11px;border:solid var(--sub);border-width:0 1.5px 1.5px 0;transform:translate(-3px,-1px) rotate(38deg);flex:none;margin-left:auto}
#chat-model-list #chat-acp-default span{min-width:0;font-weight:540}
#chat-acp-default small,#chat-agents h3{display:block;color:var(--sub);font-size:.81rem;font-weight:500}
#chat-agents h3{margin:6px 8px 2px}
#chat-agents,#chat-model-actions{border-top:1px solid var(--line);margin-top:6px}
#chat-model-actions{display:flex;justify-content:space-between;padding-top:4px}
#chat-model-actions button{font-size:.81rem;color:var(--sub)}
#chat-model-actions:not(:has(button:not([hidden]))){display:none}
#chat-add{scrollbar-width:thin}
#chat-operation{border:1px solid var(--line);border-radius:19px;width:min(460px,94vw);max-height:85dvh;padding:19px;background:var(--sheet);color:var(--ink);overflow-wrap:anywhere}
#chat-operation::backdrop{background:#11111a59}
#chat-operation .menu-title,#chat-operation-actions{display:flex;align-items:center;justify-content:space-between;gap:10px}
#chat-operation h2{font-size:1.08rem;font-weight:570;color:var(--ink)}
#chat-operation p{margin:8px 0}
#chat-operation .warning{color:var(--warning);font-size:.91rem}
#chat-operation pre{white-space:pre-wrap;overflow-wrap:anywhere;border-radius:10px;background:var(--soft);padding:12px;user-select:text}
#chat-operation-actions:not(:empty){justify-content:flex-end;margin-top:17px}
@media(pointer:coarse){
  .tools button,.composer-menu button,#chat-add button{min-height:42px}
  #chat-model-list #chat-acp button,#chat-model-list .agent-options button,#chat-model-list>button{min-height:40px}
  #chat-quick #chat-choose-model{min-height:30px}
  #chat-quick .quick-level button{width:34px;height:34px}
  .quick-level{grid-template-columns:34px 1fr 34px;height:30px}
}
@media(max-width:415px){#chat-mode[data-mode="full"]::after{display:none}}
@media(max-width:540px){#chat-effort-name{max-width:3.6em}}

#chat-outgoing{padding:18px 0 12px}
.bubble .recover-start{gap:6px;flex-wrap:wrap;margin-top:8px}
.bubble .recover-start button{border-radius:18px;padding-inline:12px}
.bubble .recover-start button:first-child{border-color:transparent;background:var(--wash);color:var(--purple)}
@media(max-width:540px){
  #chat-mode,#chat-executor{min-height:36px;font-size:.85rem;gap:4px;padding-inline:7px}
  #chat-mode .glyph:last-child,#chat-executor .glyph:first-child{display:none}
  #chat-executor{max-width:46%}
  #chat-executor .provider-label{display:none}
  .compose-box{padding:12px 7px 6px}
}
@media(max-width:358px){
  #chat-mode .glyph,#chat-executor .glyph:last-child{display:none}
  #chat-mode,#chat-executor{padding-inline:6px}
  #chat-commands{width:32px}
}
#chat-send:disabled{opacity:1;color:var(--purple);background:var(--wash);border-color:transparent}
#chat-send.retry .glyph:first-child,#chat-send:not(.retry) .glyph:last-child{display:none}
#chat-target{padding:0 6px 6px;font-size:.87rem;color:var(--purple);overflow-wrap:anywhere}
#chat-policy{text-align:center;font-size:.8rem;color:var(--sub);margin-top:13px}
summary{list-style:none}summary::-webkit-details-marker{display:none}
.capsule>summary{display:flex;align-items:center;gap:8px;color:var(--ink);border-radius:11px;padding:9px;font-size:.92rem}
.capsule>summary span{min-width:0;overflow-wrap:anywhere}
.capsule[open]>summary,button[aria-pressed="true"]{background:var(--wash);color:var(--purple)}
.capsule:not([open])>.capsule-panel{display:none}
#chat-options{justify-content:center}
.chooser{position:absolute;z-index:6;right:12px;top:calc(var(--header) - 2px);width:min(382px,calc(100vw - 24px));padding:17px;border-radius:20px;background:var(--sheet);border:1px solid var(--line);box-shadow:0 12px 46px #1a10352b;color:var(--ink);font-size:.92rem;overflow:auto;overflow-wrap:anywhere;max-height:calc(100dvh - var(--header) - 12px);overscroll-behavior:contain}
.chooser>strong{font-size:1.04rem}
.chooser>button{border:0;font-size:.92rem;min-height:40px;justify-content:flex-start;width:100%;padding:8px;gap:8px;overflow-wrap:anywhere}
.composer-capsules{display:grid;gap:4px}
.composer-capsules .capsule-panel{background:var(--rail);padding:8px 12px;border-radius:12px;margin-block:4px 10px}
.capsule-panel p{margin-block:7px}
#chat-budget{margin:0 5px 7px;font-size:.8rem}
#chat-budget.excess{color:var(--danger)}
#chat-route{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap;margin:2px 4px 7px;color:var(--sub);font-size:.86rem}
#chat-route-task{max-width:calc(100% - 3em);border-radius:9px;background:var(--wash);color:var(--purple);padding:6px;cursor:pointer;text-overflow:ellipsis}
#chat-route-note{font-size:.81rem}
.bubble .pin-work{color:var(--purple);border-color:transparent;margin-left:4px}
.chat-input .input-link{color:var(--purple);border-color:transparent;min-height:28px;padding:3px 0;justify-content:start;text-align:left;font-size:.87rem}
.chat-input .sub{margin-bottom:4px;font-size:.86rem}
.chat-input .actions{margin-top:7px}
.capsule-panel button,.sheet button{font-size:.9rem}
#chat-acp{border-top:1px solid var(--line);margin-top:10px;padding-top:10px}
.agent-options{margin:6px 0}.agent-options button{overflow-wrap:anywhere;max-width:100%}
.acp-models,.acp-efforts,.agent-options{display:flex;gap:5px;flex-wrap:wrap}
#chat-acp button{margin-block:3px;padding:7px 9px;font-size:.85rem;overflow-wrap:anywhere}
.muted,.note,#chat-model-notice,.sheet-foot,.sub{color:var(--sub);font-size:.84rem;overflow-wrap:anywhere}
#chat-help{position:relative;margin-left:auto}
#chat-help summary{display:grid;place-items:center;color:var(--sub);border-radius:10px;width:38px;height:38px}
#chat-help[open] summary{background:var(--wash);color:var(--purple)}
#chat-help>div{position:absolute;right:0;bottom:44px;z-index:5;background:var(--sheet);border:1px solid var(--line);padding:15px;
  border-radius:15px;box-shadow:var(--shadow);width:min(310px,calc(var(--rail-width) - 26px));max-height:65dvh;overflow:auto;font-size:.87rem}
#chat-help p{margin-top:8px}
#chat-status,#chat-acceptance-result{font-size:.85rem;color:var(--sub);margin:0 0 7px 5px;overflow-wrap:anywhere}
#chat-write-fault{margin:0 0 10px;color:var(--danger);font-size:.88rem}
.stage[data-empty="true"] #chat-status{text-align:center;margin:0 auto 12px}
body.quiet #chat-status,#chat-status:empty,#chat-acceptance-result:empty{display:none}
#chat-acceptance,#chat-recovery{margin:6px auto;font-size:.86rem}
#chat-acceptance-result{display:inline;margin-left:7px}
#chat-model-notice{margin-bottom:8px;padding:5px 8px;background:var(--wash);border-radius:12px}
#chat-model-leave{font-size:.87rem;border:0;color:var(--purple);padding:3px 5px;min-height:32px}
#chat-suggestions{flex-wrap:wrap;gap:7px;justify-content:center;margin-top:17px}
#chat-suggestions button{border-radius:18px;padding:6px 13px;min-height:36px;font-size:.9rem;color:var(--sub);border-color:transparent}
#chat-suggestions button:hover:enabled{color:var(--purple);background:var(--wash)}
#chat-suggestions .glyph{color:var(--purple)}
#chat-pins{display:contents}
#chat-pins button{max-width:100%;overflow-wrap:anywhere;white-space:normal}
#chat-thread{padding-block:22px 8px;min-width:0}
.exchange{display:grid;gap:16px;margin:8px 0 19px;min-width:0;grid-template-columns:minmax(0,1fr)}
.bubble{min-width:0;overflow-wrap:anywhere}
.bubble.you{justify-self:end;max-width:min(86%,644px);background:var(--mine);color:#fff;border-radius:21px;padding:8px 16px;line-height:1.55}
.bubble.you strong{display:none}
.bubble p,.bubble pre,.sheet pre{margin:0;white-space:pre-wrap;font:inherit;overflow-wrap:anywhere;word-break:break-word}
.bubble.agent{justify-self:start;min-width:0;width:fit-content;max-width:89%;line-height:1.58}
.bubble.agent>p,.bubble.agent>pre{width:fit-content;max-width:100%;background:var(--answer);color:var(--ink);border-radius:20px;padding:9px 16px;margin-bottom:4px}
.bubble.agent>strong,.reply-heading>strong{display:inline-block;font-size:.82rem;color:var(--sub);font-weight:540;overflow-wrap:anywhere;margin:0 7px 5px}
.bubble.agent>p[role="status"]{display:inline;color:var(--sub);background:none;font-size:.82rem;padding:0}
.bubble.agent>p[role="status"]+pre,.bubble.agent>p[role="status"]+p{margin-top:5px}
.bubble.agent>p[role="status"]+button{display:block}
.bubble.agent.local-reply>p{margin-bottom:0}
.local-reply .quiet-action{border:0;min-height:30px;padding:3px 7px;margin:5px 0 0 -7px;color:var(--sub);font-size:.83rem}
.local-reply .quiet-action:hover{color:var(--purple)}
.bubble pre[aria-busy=true]::after{content:"";display:inline-block;width:.42em;height:.42em;border-radius:50%;margin-left:5px;background:var(--purple)}
.reply-bold strong,.reply-title strong{font-weight:640}
.reply-title strong{font-size:1.07em;letter-spacing:-.015em}
.reply-code code,.reply-block code{font: .91em/1.65 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.reply-code code{background:color-mix(in srgb,var(--ink) 8%,transparent);padding:1px .27em;border-radius:.35em}
.reply-block{display:inline-block;vertical-align:top;position:relative;width:100%;margin:0;border:1px solid var(--line);border-radius:14px;padding:11px 13px;background:light-dark(#fbfbfd,#232325)}
.reply-block:before{content:attr(data-language);font-size:.88rem;font-weight:560;display:block;padding:0 42px 10px 0;white-space:normal;overflow-wrap:anywhere}
.reply-block code{display:block;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--purple)}
.reply-block .copy-code{position:absolute;top:4px;right:4px;margin:0;color:var(--sub)}
.copy-code .copy-reply{display:flex;align-items:center;justify-content:center}
.copy-code:before{content:attr(data-result);font-size:.8rem;position:absolute;right:100%;white-space:nowrap;background:light-dark(#fbfbfd,#232325)}
.reply-heading{display:flex;flex-wrap:wrap;align-items:center;gap:0 8px;margin-bottom:3px}
.reply-heading>strong,.reply-heading .task-buttons,.bubble .reply-heading button{margin:0}
.reply-heading>strong{min-width:0;margin-left:7px}
.reply-heading>p[role="status"],.reply-review [role="status"]{font-size:.82rem;color:var(--sub)}
.reply-heading .task-buttons{margin-left:auto}
.bubble details{margin:10px 0;border:1px solid var(--line);background:var(--sheet);border-radius:16px;padding:13px 15px}
.bubble details.approval{border-left:3px solid color-mix(in srgb,var(--purple) 55%,var(--line))}
.bubble .actions button{padding:8px 16px;border-radius:16px}
.bubble summary{font-weight:530}
.bubble summary:before{content:'›';display:inline-block;margin-right:8px}
.bubble details[open] summary:before{transform:rotate(90deg)}
.bubble details pre{max-height:36vh;overflow:auto;padding-top:7px;font-size:.94rem;line-height:1.7}
.bubble>button,.bubble .actions button{margin:5px 6px 0 0}
.bubble.agent.prior{position:relative;max-width:min(89%,calc(100% - 36px))}
.bubble.agent.prior>pre{margin-bottom:0}
.bubble.agent.prior>.open-prior{position:absolute;bottom:0;left:100%;margin:0;min-height:34px;min-width:34px;border-radius:50%}
@media(hover:hover) and (pointer:fine){
  .prior:not(:hover):not(:focus-within)>.open-prior{opacity:0}
}
.reply-heading>p[role="status"]{margin-left:8px}
.actions{flex-wrap:wrap;gap:4px}
.sheet{padding:22px 22px max(22px,env(safe-area-inset-bottom));width:min(420px,100vw);max-width:100vw;height:100dvh;max-height:none;background:var(--sheet);color:var(--ink);border:0;border-left:1px solid var(--line);margin:0 0 0 auto;box-shadow:-6px 0 40px #1a103510}
.sheet[open]{display:flex;flex-direction:column;gap:17px;animation:slide-in .18s ease-out}
.sheet::backdrop{background:light-dark(#1c163020,#05030866)}
.sheet h2{font-size:1.25rem;font-weight:600;letter-spacing:-.025em}
.sheet-head{gap:5px}.sheet h2{margin-right:auto}
.switcher{display:flex;gap:8px;border-bottom:1px solid var(--line)}
.switcher button{flex:1;border:0;padding:9px 4px 10px;border-radius:0;min-height:40px;color:var(--sub);font-size:.92rem}
.switcher button[aria-pressed="true"]{background:transparent;color:var(--purple);font-weight:570;box-shadow:inset 0 -2px var(--purple)}
.sheet-content{min-height:0;overflow:auto;overscroll-behavior:contain;flex:1;padding:3px}
.sheet-foot{justify-content:space-between;gap:10px}
.sheet-foot button{flex:none}
.sheet-content .empty{text-align:center;color:var(--sub);padding:12vh 8% 0}
.sheet-content .empty strong{color:var(--ink);font-size:1.02rem;font-weight:550;display:block;margin-bottom:8px}
#chat-activities[open]:not(:modal){
  position:fixed;inset:var(--header) 0 0 auto;z-index:3;
  height:calc(100dvh - var(--header));width:var(--pane);padding:19px 16px 14px;
  border:1px solid var(--line);border-right:none;border-bottom:none;border-radius:22px 0 0;
  background:light-dark(#f6f6f8,#29292b);box-shadow:none
}
body:has(#chat-activities[open]:not(:modal)) .stage{margin-right:var(--pane)}
#chat-activities .sheet-head{padding-left:5px;gap:2px}
#chat-activities h2{font-size:1.47rem}
#chat-activities .icon-button{border-radius:50%}
#chat-activity-rows{scrollbar-width:thin;padding:0}
.activity-date{font-size:.86rem;color:var(--sub);font-weight:520;padding:26px 6px 9px}
.activity-date:first-child{padding-top:6px}
.activity-entry{margin-bottom:3px;border-bottom:1px solid var(--line)}
.activity-entry:last-child{border-bottom:none}
.item{display:flex;align-items:center;gap:13px;text-align:left;width:100%;padding:17px 6px;justify-content:flex-start;border:0;border-radius:14px}
.item[aria-current=true]{background:var(--soft)}
.activity-icon{display:grid;place-items:center;width:42px;height:42px;flex:none;border-radius:13px;color:var(--sub);background:color-mix(in srgb,var(--ink) 7%,transparent)}
.activity-icon .glyph{width:21px;height:21px}
.item[data-state=attention] .activity-icon,.item[data-state=attention] .activity-state{color:var(--warning)}
.item[data-state=running] .activity-icon,.item[data-state=running] .activity-state{color:var(--purple)}
.item[data-state=attention] .activity-icon,.item[data-state=running] .activity-icon{background:color-mix(in srgb,currentColor 10%,transparent)}
.activity-icon.failed{color:var(--danger);background:color-mix(in srgb,currentColor 9%,transparent)}
.activity-copy{min-width:0;line-height:1.55}
.item strong,.extension strong{display:block;font-weight:550;font-size:.97rem}
.activity-copy strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.activity-copy .sub{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.item .sub{font-variant-numeric:tabular-nums;margin-top:3px;display:block;font-size:.89rem}
.review-link{display:inline-block;margin:0 0 10px 60px;font-size:.88rem}
.ext-glyph{color:var(--purple)}
#chat-pins button span:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card-actions button{overflow-wrap:anywhere;max-width:100%}
.title-line,.card-actions{justify-content:space-between;gap:7px;flex-wrap:wrap}
.extension{padding:13px 1px;border-bottom:1px solid var(--line);display:grid;gap:9px;overflow-wrap:anywhere}
.card-actions{justify-content:flex-start}
.sheet label{display:grid;gap:6px;font-weight:510;font-size:.89rem}
.sheet input,.sheet textarea,.sheet select{width:100%;font-weight:400}
.sheet textarea{resize:vertical;min-height:110px;font-size:.94rem}
.sheet .extension-form{display:grid;gap:15px}
.sheet label.extension-option{display:flex;gap:9px;align-items:center;cursor:pointer}
.sheet label.extension-option input{width:16px;height:16px;accent-color:var(--purple);margin:0}
.extension-page{overflow-wrap:anywhere;display:grid;grid-template-columns:minmax(0,1fr);gap:22px}
.extension-page h3{font-size:1.25rem;letter-spacing:-.02em;font-weight:580}
.extension-page header button{border:0;background:var(--wash);color:var(--purple)}
.extension-page header p{margin-top:12px;font-size:.95rem}
.extension-page strong{font-size:.95rem;font-weight:560}
.extension-list{padding:15px 15px 10px;background:var(--rail);border-radius:16px}
.extension-list .sub{font-variant-numeric:tabular-nums}
.extension-list progress{display:block;width:100%;height:5px;border:0;background:var(--line);accent-color:var(--purple);margin:12px 0;border-radius:3px;overflow:hidden}
.extension-list progress::-webkit-progress-bar{background:var(--line)}
.extension-list progress::-webkit-progress-value{background:var(--purple);border-radius:3px}
.extension-list .extension-option{padding-block:9px}
.extension-list .extension-option input{flex-shrink:0}
.extension-list input:checked:not(:indeterminate)+span{text-decoration:line-through;color:var(--sub)}
.extension-links{display:grid;gap:9px;grid-template-columns:minmax(0,1fr)}
.extension-links button{padding:12px;text-align:left;justify-content:space-between}
.extension-links button small{max-width:34%}
#chat-input-extensions summary{color:var(--purple);font-size:.88rem;display:inline-flex;align-items:center;gap:5px;min-height:32px;padding:3px 9px;border-radius:9px}
#chat-input-extensions[open] .glyph{transform:rotate(180deg)}
#chat-input-templates{margin-top:7px;padding:12px;border-radius:12px;background:var(--rail)}
#chat-input-templates .extension{padding:7px 0}
#chat-input-templates .extension:last-child{border-bottom:none}
#chat-input-templates button{max-width:100%;overflow-wrap:anywhere}
.sheet pre{font-size:.85rem;max-height:14rem;padding:10px 12px;border-radius:9px;overflow:auto;background:var(--rail)}
.sheet code{font: .84rem ui-monospace,monospace;color:var(--sub);overflow-wrap:anywhere}
.sheet-content .more{width:100%;margin:14px 0}
@keyframes slide-in{from{transform:translateX(14px);opacity:0}}
@media(max-width:820px){
  :root{--gutter:18px}
  .tag{max-width:calc(50vw - 146px)}
  #chat-help>div{width:min(255px,calc(86vw - 28px))}
}
@media(max-width:550px){
  :root{--gutter:12px;--header:54px}
  main>header{padding:6px 8px}
  #chat-avatar{top:5px}
  #chat-avatar .rundo-mark{width:33px;height:33px}
  #chat-avatar span{font-size:.76rem;padding:0 6px}
  #chat-activity{padding:0 7px;gap:5px}
  #chat-badge{display:none}
  #chat-activity:is([data-lane-hint="attention"],[data-lane-hint="running"]):after{
    content:"";position:absolute;top:2px;right:1px;width:8px;height:8px;border-radius:50%;background:var(--purple)
  }
  #chat-activity[data-lane-hint="attention"]:after{background:var(--warning)}
  .header-title,.header-actions{gap:0}
  .tag{font-size:.74rem;margin-left:1px;max-width:calc(50vw - 128px)}
  #chat-run{gap:1px}
  #chat-run button{padding:5px;font-size:.84rem;min-height:38px}
  #chat-status.approved:not(:empty)+#chat-run .running{display:none}
  .stage[data-empty="true"] .dock{padding-bottom:clamp(20px,6vh,64px)}
  #chat-message{font-size:16px;max-height:23dvh}
  .tools{gap:3px;margin-top:4px}
  #chat-suggestions{gap:0 4px;margin-top:11px}
  #chat-suggestions button{font-size:.86rem;padding:8px;min-height:40px}
  #chat-suggestions .glyph{width:16px;height:16px}
  #chat-welcome h2{font-size:1.66rem}
  #chat-welcome{padding-bottom:21px}
  .mark{height:64px;width:80px;margin-bottom:12px}
  .sheet{padding:15px 15px max(15px,env(safe-area-inset-bottom))}
  .stage[data-empty="false"] .dock{padding-bottom:max(9px,env(safe-area-inset-bottom))}
  .bubble.you,.bubble.agent{max-width:94%}
  .bubble.you,.bubble.agent>p,.bubble.agent>pre{padding-inline:13px}
  .reply-review{gap:2px}
}
@media(max-width:390px){
  #chat-suggestions button{padding-inline:6px}
  #chat-activity{padding-inline:4px}
  .tag{max-width:calc(50vw - 125px);white-space:normal;line-height:1.15;overflow-wrap:normal;text-wrap:balance}
  .tag[data-fake=true]{font-size:0}
  .tag[data-fake=true]:after{content:"Fake";font-size:.78rem}
}
@media(max-width:355px){
  #chat-suggestions .glyph,#chat-activity>span:not(#chat-badge){display:none}
  #chat-activity{width:40px}
  #chat-run button{padding-inline:4px}
}
@media(max-height:545px){
  .mark{display:none}
  #chat-welcome{padding:9px 0}
  #chat-welcome h2{font-size:1.35rem}
  .stage[data-empty="false"] .dock{position:static}
}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;

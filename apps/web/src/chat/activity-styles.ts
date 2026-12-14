export const activityCss=`
#chat-activities[open]{animation:none}
#chat-activities[open]:not(:modal){
  position:fixed;inset:var(--header) 0 0 auto;z-index:3;
  height:calc(100dvh - var(--header));width:var(--pane);padding:18px 16px 14px;
  border:1px solid var(--line);border-right:none;border-bottom:none;border-radius:21px 0 0;
  background:light-dark(#f6f6f9,#252528);box-shadow:none
}
body:has(#chat-activities[open]:not(:modal)) .stage{margin-right:var(--pane)}
#chat-activities .activity-pane{display:flex;flex-direction:column;gap:12px;min-height:0;min-width:0;height:100%}
#chat-activities .sheet-head{padding-left:4px;gap:1px;flex:none;min-width:0;flex-wrap:wrap}
#chat-activities .sheet-content{scrollbar-width:thin;scroll-padding-block:8px}
#chat-activities .icon-button{border-radius:50%}
#chat-activities .sheet-foot:has(p:empty, p[hidden]):has(button[hidden]){display:none}
#chat-activities .pane-back{padding:3px 6px 3px 0;border:0;gap:4px;color:var(--purple);font-size:.88rem;flex:none}
#chat-activities .pane-back .glyph{width:15px;height:15px}
#activity-title{font-size:1.38rem;padding-right:5px}
#chat-activities .pane-back:not([hidden])+h2,#chat-inspector-title,#chat-progress-title{
  font-size:1.02rem;letter-spacing:0;text-align:center;margin:auto;min-width:0
}
#chat-activities #chat-channel-filter{font-size:.86rem;color:var(--ink);width:auto;max-width:8rem;background-color:var(--sheet);
  padding:4px 7px;border-radius:10px;min-height:34px;border:1px solid var(--line);margin-right:4px}
#chat-activity-back:not([hidden])~#chat-channel-filter:not([hidden]){order:2;width:100%;max-width:none;margin:8px 3px 0 0}
#chat-source-note{margin:-4px 5px 0}
#chat-activity-rows{padding:0 3px 14px}
.activity-group,.activity-line,.fact-pair,.inspector-links{display:flex;align-items:center;justify-content:space-between;gap:8px}
.activity-group{padding:0 3px;margin-top:17px;min-height:29px}
.activity-group:first-child{margin-top:0}
.activity-group h3,.activity-date,.task-facts h4,#chat-inspector-result h4{
  font-size:.85rem;line-height:1.45;color:var(--sub);font-weight:520;margin:0
}
.activity-date{padding:21px 4px 9px}
.activity-date:first-child{padding-top:6px}
.activity-group h3 span{padding-left:7px;font-variant-numeric:tabular-nums}
.activity-group button{padding:1px 2px 1px 6px;border:0;font-size:.83rem;color:var(--purple);min-height:32px}
#chat-activity-rows .item{
  display:flex;align-items:center;justify-content:flex-start;gap:12px;text-align:left;position:relative;
  padding:14px 5px;width:100%;min-height:65px;border:none;border-radius:12px
}
#chat-activity-rows .item+.item:before{
  content:'';position:absolute;inset:0 6px auto 53px;height:1px;background:var(--line)
}
#chat-activity-rows .item[aria-current=true]{background:var(--soft)}
#chat-activity-rows .item:hover{background:color-mix(in srgb,var(--ink) 6%,transparent)}
#chat-activity-rows .item:focus-visible{outline-offset:-2px}
.activity-icon{display:grid;place-items:center;width:36px;height:36px;flex:none;border-radius:11px;color:var(--sub);background:color-mix(in srgb,currentColor 10%,transparent)}
.activity-icon .glyph{width:18px;height:18px}
:is(.item,.task-heading)[data-state=attention] :is(.activity-icon,.activity-state){color:var(--warning)}
:is(.item,.task-heading)[data-state=running] :is(.activity-icon,.activity-state){color:var(--purple)}
:is(.item,.task-heading)[data-state=history] .activity-icon{color:var(--ok)}
:is(.item,.task-heading) .activity-icon.failed{color:var(--danger);background:color-mix(in srgb,currentColor 10%,transparent)}
.activity-copy{display:block;flex:1;min-width:0;line-height:1.45}
.activity-copy strong{font-weight:550;font-size:.96rem;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.activity-line{align-items:baseline}
.activity-line time{color:var(--sub);font-size:.79rem;flex:none;font-variant-numeric:tabular-nums}
.activity-copy .sub{display:block;margin-top:4px;font-size:.84rem;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
#chat-activity-note{font-size:.84rem;color:var(--sub)}
#chat-activity-note[data-failed=true]{color:var(--warning)}
#chat-overview{padding:4px;overflow-wrap:anywhere}
.task-facts,.fact-section,#chat-inspector-review,#chat-inspector-result{display:flex;flex-direction:column;gap:13px;min-width:0}
.task-heading{display:flex;align-items:flex-start;gap:12px;margin-top:5px}
.task-heading h3{font-size:1.08rem;font-weight:600;line-height:1.45}
.task-heading .task-state{margin-top:5px;font-size:.9rem}
.task-heading .sub{margin-top:3px;font-size:.81rem;font-variant-numeric:tabular-nums}
.task-heading[data-state=attention] .task-state{color:var(--warning)}
.task-heading[data-state=running] .task-state{color:var(--purple)}
.task-heading .activity-icon{width:40px;height:40px}
.task-hint,.origin-label{font-size:.93rem;line-height:1.65}
.origin-label{font-weight:510;color:var(--purple)}
.origin-label[data-review=true],.task-facts .warning{color:var(--warning)}
.fact-section{gap:8px;border-top:1px solid var(--line);padding-top:13px}
.fact-pair{font-size:.89rem}
.fact-pair .sub{flex:none}
.fact-section .reference{display:flex;align-items:baseline;gap:8px;font-size:.91rem}
.reference .glyph{color:var(--sub);width:16px;height:16px;flex:none;align-self:flex-start;margin-top:3px}
.fact-section button.fact-pair{font-size:.91rem;text-align:left;padding:4px 0;border:0;color:var(--purple);min-height:32px}
.fact-section button.fact-pair:hover{text-decoration:underline}
.inspector-tools,.inspector-links{display:flex;gap:6px;flex-wrap:wrap}
.inspector-tools button,.inspector-links button{font-size:.88rem;min-height:36px;padding:5px 11px}
.inspector-tools button{background:var(--sheet)}
.inspector-tools .result-toggle{background:var(--wash);color:var(--purple);border-color:transparent}
.inspector-tools .stop{color:var(--danger)}
.inspector-tools:empty,.inspector-links:empty,#chat-inspector-review:empty,#chat-inspector-result:empty,#chat-inspector-note:empty{display:none}
.inspector-links{border-top:1px solid var(--line);padding-top:8px}
.inspector-links button,#chat-inspector .quiet-action{border:0;padding-inline:0;color:var(--purple)}
#chat-inspector .review-link{font-size:.88rem;color:var(--purple);padding-block:6px;align-self:flex-start}
#chat-inspector button.review-link{background:var(--sheet);margin:0}
#chat-inspector-note{color:var(--sub);font-size:.87rem;margin:12px 0}
#chat-inspector-review,#chat-inspector-result{margin-top:15px}
#chat-inspector-review details{padding:11px;background:var(--sheet);border:1px solid var(--line);border-radius:12px}
#chat-inspector-review details summary{font-weight:560}
#chat-inspector-review details p{margin-top:8px}
#chat-inspector-review pre,#chat-inspector-result pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;font:inherit;font-size:.94rem;line-height:1.65}
#chat-inspector-review pre{margin-top:10px;max-height:42vh}
#chat-inspector-result pre{margin:0;max-height:none;background:var(--sheet);border:1px solid var(--line);border-radius:13px}
#chat-inspector :is(.primary,.quiet-action){align-self:flex-start}
@media(max-width:550px){
  #chat-activities{padding:13px 13px max(14px,env(safe-area-inset-bottom))}
  #chat-activities .icon-button{min-width:36px}
  #chat-activities .pane-back{padding-right:4px}
  #chat-activities .sheet-head{padding-left:2px}
  #chat-activities .activity-pane{gap:9px}
  #chat-progress-title{font-size:.92rem}
}
@media(pointer:coarse){
  #chat-activities :is(button,.pane-back,.activity-group button,.inspector-tools button,.inspector-links button,#chat-channel-filter){min-height:44px}
  #chat-activities .sheet-head .icon-button{min-width:42px}
}
`;

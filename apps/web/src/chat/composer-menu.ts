/** Only one non-modal panel belongs to the composer. Anchor inside the real
 * visible viewport, including when the keyboard or side pane resizes it. */
export const composerMenuJs=String.raw`
let picker,placeFrame;
function placeComposerMenu(){
  placeFrame=undefined;
  if(!picker)return;
  const {control,panel,align}=picker,view=window.visualViewport;
  const left=view?.offsetLeft||0,top=view?.offsetTop||0;
  const width=view?.width||innerWidth,bottom=top+(view?.height||innerHeight);
  const anchor=control.getBoundingClientRect(),box=control.closest('.compose-box').getBoundingClientRect();
  if(anchor.bottom<top||anchor.top>bottom){closeComposerMenu();return;}
  panel.style.maxWidth=Math.max(100,width-20)+'px';
  if(align==='box')panel.style.width=Math.round(box.width)+'px';
  const limit=align==='end'?(matchMedia('(pointer:coarse)').matches?404:322):Infinity;
  const desired=Math.min(limit,panel.scrollHeight+2);
  // Preserve the draft on narrow screens when the entire panel fits above it.
  const byButton=align==='end'&&(width>540||box.top-top-18<desired);
  const above=(byButton?anchor:box).top-top-18,below=bottom-box.bottom-18;
  const up=above>=Math.min(270,desired)||above>=below;
  const end=byButton||up&&above<Math.min(270,desired)?anchor.top-7:box.top-8;
  const available=up?end-top-10:below;
  panel.style.maxHeight=Math.max(78,Math.min(limit,available,bottom-top-18))+'px';
  const x=align==='box'?box.left:align==='end'?anchor.right-panel.offsetWidth:anchor.left;
  const y=up?end-panel.offsetHeight:box.bottom+8;
  panel.style.left=Math.round(Math.max(left+10,Math.min(x,left+width-panel.offsetWidth-10)))+'px';
  panel.style.top=Math.round(Math.max(top+8,Math.min(y,bottom-panel.offsetHeight-8)))+'px';
}
function requestPlacement(){
  if(picker&&!placeFrame)placeFrame=requestAnimationFrame(placeComposerMenu);
}
function closeComposerMenu(restore=false){
  if(!picker)return;
  const {control,panel,observer,stop}=picker;picker=undefined;
  if(placeFrame)cancelAnimationFrame(placeFrame);placeFrame=undefined;
  observer?.disconnect();stop.abort();control.setAttribute('aria-expanded','false');
  panel.close();
  if(control===$('executor'))clearExecutor();
  if(control===$('commands'))clearAddView();
  if(restore&&control.isConnected&&!control.hidden)control.focus({preventScroll:true});
}
function showComposerMenu(control,panel,align,initial){
  closeCapsules();closeRail();
  const stop=new AbortController(),observer=window.ResizeObserver?new ResizeObserver(requestPlacement):undefined;
  picker={control,panel,align,observer,stop};
  control.setAttribute('aria-expanded','true');
  panel.show();panel.scrollTop=0;placeComposerMenu();
  if(!panel.open)return;
  const options={signal:stop.signal,passive:true};
  window.addEventListener('resize',requestPlacement,options);
  window.visualViewport?.addEventListener('resize',requestPlacement,options);
  window.visualViewport?.addEventListener('scroll',requestPlacement,options);
  $('stage').addEventListener('scroll',requestPlacement,options);
  observer?.observe(panel);observer?.observe($('form'));
  initial.focus({preventScroll:true});
}
function outsideComposerMenu(event){
  if(picker&&!picker.panel.contains(event.target)&&!picker.control.contains(event.target))closeComposerMenu();
}
document.addEventListener('pointerdown',outsideComposerMenu);
document.addEventListener('focusin',outsideComposerMenu);
document.addEventListener('keydown',event=>{
  if(!picker||event.isComposing||event.defaultPrevented)return;
  if(event.key==='Escape'){
    event.preventDefault();
    if(picker.control===$('executor')&&modelBack())return;
    if(picker.control===$('commands')&&!addPicker.hidden){$('add-back').click();return;}
    closeComposerMenu(true);return;
  }
  if(event.target.matches?.('input,textarea,select'))return;
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const buttons=Array.from(picker.panel.querySelectorAll('button:enabled')).filter(node=>node.getClientRects().length);
  if(!buttons.length)return;
  const index=buttons.indexOf(document.activeElement);
  const at=event.key==='Home'?0:event.key==='End'?buttons.length-1:
    (index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
  event.preventDefault();buttons[at].focus();
});
`;

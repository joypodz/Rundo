import {mountExtensionPage} from './extension-page.ts';

/** An extension never runs in the page. All entry points use the same host
 * command with a server-issued catalogue revision. No task identity travels. */
export const chatExtensionsJs=String.raw`
const mountExtensionPage=(${mountExtensionPage.toString()});
const extPath=tasks+'/extensions',extPanel=$('extensions'),extRows=$('ext-rows');
let extOn=false,extPage,extTicket=0,extMenuTicket=0,extBusy=false;
const extNote=text=>{$('ext-status').textContent=text;};
function resetExtensions(){
  extTicket++;extMenuTicket++;extOn=false;extBusy=false;extPage=undefined;
  clearExtMenu();extRows.replaceChildren();extNote('');
  $('rail-manage').hidden=$('manage').hidden=$('more-extensions').hidden=true;
}
function clearExtMenu(){
  $('pages').hidden=true;$('pages').replaceChildren();$('pins').replaceChildren();
}
function drawExtPages(pages,revision){
  if(!Array.isArray(pages)||pages.length>3)throw Error();
  const rail=$('pages');
  rail.replaceChildren();
  for(const page of pages){
    if(typeof page.id!=='string'||typeof page.title!=='string')throw Error();
    const button=action(rail,'',()=>void showExtensionPage(page.id,revision,true));
    button.className='rail-item';button.setAttribute('aria-haspopup','dialog');
    button.setAttribute('aria-label','打开扩展 · '+page.title);
    button.title='扩展 · '+page.title+' · '+page.id;
    add(button,'span','◇','ext-glyph').setAttribute('aria-hidden','true');
    add(button,'span',page.title);
    add(button,'small','扩展');
  }
  rail.hidden=!pages.length;
}
function extensionIssue(session,e,panel){
  if(!same(session))return;
  const text=e?.manifest?'未添加。'+e.manifest:e?.status===409?'扩展可能已变更、停用或重复。请刷新后核对。':
    e?.status===400?'请检查扩展格式、字数和设置。':'扩展状态未确认。请重新打开核对。';
  if(e?.status===401)recover(session,e,text);
  else if(panel&&extPanel.open)extNote(text);else showStatus(text);
}
async function readPins(){
  const session=who,ticket=++extMenuTicket;
  if(!session||!extOn)return;
  try{
    const menu=await request(session,extPath);
    if(!same(session)||ticket!==extMenuTicket||!extOn)return;
    if(!digest.test(menu.revision)||!Array.isArray(menu.items)||menu.items.length>3)throw Error();
    drawExtPages(menu.pages??[],menu.revision);
    $('pins').replaceChildren();
    for(const item of menu.items){
      const button=action($('pins'),'',()=>void invokeExtension(item.packageId,item,menu.revision,button));
      add(button,'span','◇','ext-glyph').setAttribute('aria-hidden','true');
      add(button,'span',item.label);
      button.setAttribute('aria-label','扩展 · '+item.label);
      button.title='扩展 · '+item.title+' · '+(item.type==='draft'?'填入草稿':'查看活动');
    }
  }catch(e){
    if(ticket===extMenuTicket&&same(session)){
      clearExtMenu();
      if(e?.status===401)recover(session,e,'连接已失效。');
    }
  }
}
function configureExtensions(enabled){
  if(extOn===enabled)return;
  if(!enabled){extPanel.close();resetExtensions();return;}
  extOn=true;$('rail-manage').hidden=$('manage').hidden=false;void readPins();
}
async function resolveContribution(session,id,item,revision,placement,signal){
  const data=await request(session,extPath,{op:'invoke',revision,id,action:item.id,...(placement?{placement}:{})},4500,signal);
  const result=data.result;
  if(data.revision!==revision||!result||result.type!==item.type||result.placement!==placement)throw Error();
  if(result.type==='draft'&&typeof result.text==='string'&&result.text.trim()&&
    new TextEncoder().encode(result.text).byteLength<=(placement?3000:8192))return result;
  if(!placement&&result.type==='activity'&&['attention','running','history'].includes(result.lane))return result;
  throw Error();
}
async function invokeExtension(id,item,revision,node){
  const session=who,ticket=extTicket,fromPanel=extPanel.open;
  if(!session||!extOn||extBusy||!node.isConnected)return;
  if(item.type==='draft'&&!canFill()){
    const message='已有草稿或未确认的委派。请先处理后再填入。';
    if(fromPanel)extNote(message);else showStatus(message);
    return;
  }
  const valid=()=>same(session)&&ticket===extTicket&&fromPanel===extPanel.open&&node.isConnected;
  node.disabled=true;
  try{
    const result=await resolveContribution(session,id,item,revision);
    if(!valid())return;
    extPanel.close();
    if(result.type==='draft')fillComposer(result.text);
    else showActivity(result.lane);
  }catch(e){
    if(valid()){extensionIssue(session,e,fromPanel);void readPins();}
  }finally{node.disabled=false;}
}
function extTab(tab){
  extPage=tab;
  extPanel.querySelector('.switcher').hidden=tab==='page';
  document.getElementById('extension-title').textContent=tab==='page'?'扩展页面':'扩展';
  for(const el of extPanel.querySelectorAll('[data-ext]'))el.setAttribute('aria-pressed',String(el.dataset.ext===tab));
}
const extCurrent=(session,ticket)=>same(session)&&ticket===extTicket&&extPanel.open;
async function commitExtension(command,revision,button,inspect){
  const session=who,ticket=extTicket;
  if(!session||!extOn||!button.isConnected||!extPanel.open||extBusy)return;
  // An editor must not accept changes which would then disappear behind
  // the receipt for an earlier snapshot. Keep close/navigation available.
  const editing=Array.from(extRows.querySelectorAll('input:enabled,textarea:enabled,select:enabled'));
  for(const field of editing)field.disabled=true;
  extBusy=true;button.disabled=true;extNote('正在保存…');
  try{
    const result=await request(session,extPath,{...command,revision});
    if(!same(session))return;
    void readPins();
    if(!extCurrent(session,ticket))return;
    if(!digest.test(result.revision)||result.revision===revision)throw Error();
    const note={install:'已添加并启用。可在快捷操作中使用。',remove:'已移除这项扩展。',enabled:command.enabled?'已启用。':'已停用。',choose:'设置已保存。',pin:command.pinned?'页面已固定到侧栏。':'已取消固定。'}[command.op];
    if(inspect)void showPackage(command.id,note);else void browseExtensions('manage',undefined,note);
  }catch(e){
    if(extCurrent(session,ticket)){
      if(e?.status===409&&command.op==='pin'&&command.pinned)extNote('最多固定 3 个页面。请核对已固定项或刷新扩展。');
      else extensionIssue(session,e,true);
    }
    if(same(session))void readPins();
  }finally{
    if(same(session)){
      for(const field of editing)field.disabled=false;
      extBusy=false;button.disabled=false;
    }
  }
}
function pageControls(parent,id,page,revision,inspect){
  if(typeof page?.pinned!=='boolean')return;
  action(parent,'打开页面',()=>void showExtensionPage(id,revision));
  const pin=action(parent,page.pinned?'取消固定':'固定到侧栏',()=>void commitExtension({op:'pin',id,pinned:!page.pinned},revision,pin,inspect));
}
async function showExtensionPage(id,expected,fromRail=false){
  const session=who,ticket=++extTicket;
  if(!session||!extOn)return;
  sheet('extensions');extTab('page');extRows.replaceChildren();extRows.scrollTop=0;
  extNote('正在读取页面…');
  const current=()=>extCurrent(session,ticket);
  try{
    const data=await request(session,extPath+'?id='+encodeURIComponent(id));
    if(!current())return;
    let revision=data.revision;
    if(!digest.test(revision)||data.manifest?.id!==id)throw Error();
    if(!data.enabled||!data.page||(fromRail&&!data.page.pinned)||(expected&&revision!==expected)){
      void readPins();
      return void browseExtensions('manage',undefined,'扩展已更新，请重新选择。');
    }
    const save=async checked=>{
      if(!current()||extBusy)return false;
      extBusy=true;extNote('正在保存清单…');
      try{
        const result=await request(session,extPath,{op:'check',revision,id,checked});
        if(!same(session))return false;
        void readPins();
        if(!current())return false;
        if(!digest.test(result.revision)||result.revision===revision)throw Error();
        revision=result.revision;
        extNote('清单已保存。仅供个人记录。');
        return true;
      }catch(e){
        if(current())extensionIssue(session,e,true);
        if(same(session))void readPins();
        return false;
      }finally{if(same(session))extBusy=false;}
    };
    mountExtensionPage(extRows,data,{save,reload:()=>void showExtensionPage(id),
      settings:()=>void showPackage(id),invoke:(item,button)=>void invokeExtension(id,item,revision,button)});
    extNote(data.page.checked.length?'勾选仅供个人记录，不会启动任务、批准或验收。':'操作只会填入草稿或打开活动。');
  }catch(e){
    if(current()){extensionIssue(session,e,true);void readPins();}
  }
}
function previewManifest(container,manifest,choices=[]){
  const title=add(container,'div',undefined,'title-line');add(title,'strong',manifest.title);
  add(title,'span','v'+manifest.version,'sub');add(container,'code',manifest.id);
  if(manifest.page){
    const card=add(container,'section',undefined,'extension');
    add(card,'strong','可固定到侧栏的扩展页面');
    add(card,'p',manifest.page.description);
    if(manifest.page.checklist){
      for(const step of manifest.page.checklist)add(card,'p','○ '+step,'sub');
      add(card,'p','个人勾选记录不会随清单分享。','sub');
    }
  }
  for(const [i,item] of manifest.actions.entries()){
    const card=add(container,'section',undefined,'extension');
    add(card,'strong',item.label);
    if(item.type==='draft'){
      add(card,'span',item.alsoIn==='task.input'?'可填入草稿和补充说明':'只填入草稿','sub');add(card,'pre',item.text);
      if(item.preference){
        add(card,'p',item.preference.label,'sub');
        for(const [j,opt] of item.preference.choices.entries()){
          add(card,'p',(j===(choices[i]??0)?'✓ ':'')+opt.label,'sub');
          if(opt.suffix)add(card,'pre',opt.suffix);
        }
      }
    }else add(card,'p','打开活动 · '+({attention:'待我处理',running:'进行中',history:'历史'}[item.lane]||'未知'),'sub');
  }
}
async function showPackage(id,note='可以核对全部内容、修改偏好或移除。'){
  const session=who,ticket=++extTicket;
  if(!session||!extOn)return;
  extTab('manage');extRows.replaceChildren();extNote('正在读取…');
  try{
    const value=await request(session,extPath+'?id='+encodeURIComponent(id));
    if(!extCurrent(session,ticket))return;
    const {manifest,choices,revision}=value;
    if(manifest?.id!==id||!digest.test(revision))throw Error();
    const box=add(extRows,'div',undefined,'extension-form');
    action(box,'‹ 全部扩展',()=>void browseExtensions('manage'));
    if(value.enabled&&value.page)pageControls(add(box,'div',undefined,'card-actions'),id,value.page,revision,true);
    previewManifest(box,manifest,choices);
    for(const [i,item] of manifest.actions.entries()){
      if(!item.preference)continue;
      const label=add(box,'label',item.label+' · '+item.preference.label),select=add(label,'select');
      for(const [j,opt] of item.preference.choices.entries())add(select,'option',opt.label).value=String(j);
      select.value=String(choices[i]);
      const save=action(box,'保存设置',()=>void commitExtension({op:'choose',id,action:item.id,index:Number(select.value)},revision,save,true));
    }
    const exp=add(box,'details');add(exp,'summary','查看可分享的 JSON');
    add(exp,'pre',JSON.stringify(manifest,null,2));
    const remove=action(box,'移除扩展',()=>{
      remove.hidden=true;
      add(box,'p','移除后将清除设置和个人清单记录。已填入的草稿仍会保留。','sub');
      const confirm=action(box,'确认移除',()=>void commitExtension({op:'remove',id},revision,confirm));confirm.className='danger';
    });
    remove.className='danger';extNote(note);extRows.scrollTop=0;
  }catch(e){if(extCurrent(session,ticket))extensionIssue(session,e,true);}
}
function newExtension(revision){
  const form=add(extRows,'form',undefined,'extension-form');
  form.autocomplete='off';
  const title=add(add(form,'label','快捷操作名称'),'input');
  title.maxLength=16;title.placeholder='例如，每周回顾';title.required=true;
  const input=add(add(form,'label','草稿内容'),'textarea');
  input.maxLength=1800;input.placeholder='写下常用的提示。点击快捷操作后可再编辑。';input.required=true;
  const option=add(form,'label','也用于补充说明','extension-option');
  const allow=add(option,'input');allow.type='checkbox';option.prepend(allow);
  const include=add(form,'label','也创建扩展页面','extension-option');
  const withPage=add(include,'input');withPage.type='checkbox';include.prepend(withPage);
  const editor=add(form,'div',undefined,'extension-form');
  editor.hidden=true;
  const description=add(add(editor,'label','页面说明'),'input');
  description.maxLength=160;description.placeholder='例如，整理评审记录，跟进待确认项';
  const steps=add(add(editor,'label','个人清单（选填）'),'textarea');
  steps.maxLength=640;steps.placeholder='每行一项，最多 8 项\n例如，核对评审意见\n整理修改建议';
  add(editor,'p','添加后可在管理中把页面固定到侧栏。','sub');
  withPage.addEventListener('change',()=>{
    editor.hidden=!withPage.checked;description.required=withPage.checked;
    if(withPage.checked)description.focus();
  });
  const save=add(form,'button','添加快捷操作','primary');save.type='submit';
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const name=title.value.trim(),text=input.value;
    if(!name||!text.trim()){extNote('请填写名称和草稿。');return;}
    if(allow.checked&&new TextEncoder().encode(text).byteLength>3000){extNote('用于补充说明的草稿不能超过 3,000 字节。');return;}
    const checklist=steps.value.split('\n').map(s=>s.trim()).filter(Boolean);
    const detail=description.value.trim();
    if(withPage.checked&&(!detail||checklist.length>8||new Set(checklist).size!==checklist.length||checklist.some(step=>step.length>72))){
      extNote('请填写页面说明。清单最多 8 项，每项最多 72 字且不能重复。');return;
    }
    const manifest={schemaVersion:1,id:'personal.d-'+crypto.randomUUID().slice(0,16),title:name,version:'1.0.0',
      ...(withPage.checked?{page:{description:detail,...(checklist.length?{checklist}:{})}}:{}),
      actions:[{id:'fill',type:'draft',label:name,text,...(allow.checked?{alsoIn:'task.input'}:{})}]};
    void commitExtension({op:'install',manifest},revision,save);
  });
  const section=add(extRows,'section',undefined,'extension');
  add(section,'strong','从 JSON 添加');
  add(section,'p','只接受声明式操作。内容保存在当前工作区，请勿包含密钥。','sub');
  const raw=add(add(section,'label','扩展清单'),'textarea');
  raw.maxLength=16384;raw.spellcheck=false;raw.placeholder='粘贴 schemaVersion 为 1 的 JSON';
  const preview=action(section,'预览清单',()=>{
    detail.replaceChildren();
    try{
      const manifest=JSON.parse(raw.value);
      if(!manifest||manifest.schemaVersion!==1||typeof manifest.id!=='string'||typeof manifest.title!=='string'||
        !Array.isArray(manifest.actions)||manifest.actions.length<1||manifest.actions.length>4||
        !manifest.actions.every(item=>item&&['draft','activity'].includes(item.type))||
        new TextEncoder().encode(JSON.stringify(manifest)).byteLength>8192)throw Error();
      previewManifest(detail,manifest);
      const original=add(detail,'details');add(original,'summary','核对解析后的清单');add(original,'pre',JSON.stringify(manifest,null,2));
      const confirm=action(detail,'确认添加',()=>void commitExtension({op:'install',manifest},revision,confirm));
      confirm.className='primary';extNote('请核对名称、操作和全部草稿。保存时会再次校验格式。');
      detail.scrollIntoView({block:'nearest'});
    }catch{detail.replaceChildren();extNote('无法预览。请检查清单格式和大小。');}
  });
  const detail=add(section,'div',undefined,'extension-form');
  raw.addEventListener('input',()=>{detail.replaceChildren();preview.disabled=!raw.value.trim();});
}
async function browseExtensions(tab,after,note){
  const session=who,ticket=++extTicket;
  if(!session||!extOn)return;
  sheet('extensions');extTab(tab);
  if(!after){extRows.replaceChildren();extRows.scrollTop=0;}
  extNote('正在读取…');
  try{
    const value=await request(session,extPath+(tab==='new'?'':'?mode='+tab+(after?'&after='+encodeURIComponent(after.id):'')));
    if(!extCurrent(session,ticket))return;
    const {revision,items}=value;
    if(!digest.test(revision)||!Array.isArray(items)||items.length>12)throw Error();
    if(after&&after.revision!==revision)return void browseExtensions(tab,undefined,'扩展已更新，请重新选择。');
    extRows.querySelector('.more')?.remove();
    if(tab==='new'){newExtension(revision);extNote('快捷操作只填入草稿，不会自动发送。');return;}
    if(!items.length&&!after){
      emptyList(extRows,tab==='manage'?'还没有扩展':'还没有启用快捷操作','添加常用草稿，或导入一份扩展清单。');
      action(extRows,'添加扩展',()=>void browseExtensions('new')).className='more';
    }
    for(const item of items){
      const card=add(extRows,'section',undefined,'extension');
      const line=add(card,'div',undefined,'title-line');add(line,'strong',item.title);
      add(line,'span',item.enabled?'已启用':'已停用','sub');add(card,'code',item.id+' · '+item.version);
      const buttons=add(card,'div',undefined,'card-actions');
      if(tab==='manage'){
        if(item.enabled)pageControls(buttons,item.id,item,revision,false);
        action(buttons,'设置与详情',()=>void showPackage(item.id));
        const btn=action(buttons,item.enabled?'停用':'启用',()=>void commitExtension({op:'enabled',id:item.id,enabled:!item.enabled},revision,btn));
      }else for(const opt of item.actions){
        const button=action(buttons,opt.label,()=>void invokeExtension(item.id,opt,revision,button));
        button.title=opt.type==='draft'?'填入草稿':'打开活动';
      }
    }
    if(value.after)action(extRows,'加载更多',()=>void browseExtensions(tab,{id:value.after,revision})).className='more';
    extNote(note||(tab==='manage'?'最多固定 3 个页面。停用会取消固定，保留个人记录。':'扩展只能填写草稿和打开活动。'));
  }catch(e){if(extCurrent(session,ticket))extensionIssue(session,e,true);}
}
$('browse-extensions').addEventListener('click',()=>void browseExtensions('actions'));
for(const entry of [$('rail-manage'),$('manage')])entry.addEventListener('click',()=>void browseExtensions('manage'));
for(const el of extPanel.querySelectorAll('[data-ext]'))el.addEventListener('click',()=>void browseExtensions(el.dataset.ext));
extPanel.addEventListener('close',()=>{
  if(extPanel.open)return;
  extTicket++;extRows.replaceChildren();extNote('');
});
`;

import type {WebExtensionV1} from '@rundo/protocol';

type Contribution=WebExtensionV1['actions'][number];
type PageData={manifest:WebExtensionV1;choices:number[];page:{checked:boolean[]}};
type PageControls={
  save:(checked:boolean[])=>Promise<boolean>;
  reload:()=>void;
  settings:()=>void;
  invoke:(item:Contribution,button:HTMLButtonElement)=>void;
};

/** Self-contained browser view embedded by the chat shell. The host supplies
 * scoped controls, never extension code. Render all contributions as text. */
export function mountExtensionPage(root:HTMLElement,{manifest,page,choices}:PageData,host:PageControls){
  const info=manifest.page,steps=info?.checklist??[];
  if(!info||steps.length!==page.checked.length||!page.checked.every(v=>typeof v==='boolean'))throw Error();
  const add=<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text?:string,style?:string)=>{
    const el=document.createElement(tag);
    if(style)el.className=style;
    if(text!==undefined)el.textContent=text;
    parent.append(el);
    return el;
  };
  const button=(parent:HTMLElement,label:string,run:(button:HTMLButtonElement)=>void)=>{
    const b=add(parent,'button',label);
    b.type='button';
    b.addEventListener('click',()=>run(b));
    return b;
  };
  const view=add(root,'article',undefined,'extension-page');
  const header=add(view,'header');
  const line=add(header,'div',undefined,'title-line');
  add(line,'h3',manifest.title);
  button(line,'设置与详情',host.settings);
  add(header,'code',manifest.id+' · v'+manifest.version);
  add(header,'p',info.description);
  if(steps.length){
    const section=add(view,'section',undefined,'extension-list');
    const top=add(section,'div',undefined,'title-line');
    add(top,'strong','个人清单');
    const count=add(top,'span',undefined,'sub');
    const meter=add(section,'progress');
    meter.setAttribute('aria-label','已勾选的清单项目');
    meter.max=steps.length;
    const status=(values:boolean[])=>{
      meter.value=values.filter(Boolean).length;
      count.textContent=meter.value+' / '+steps.length;
    };
    status(page.checked);
    const fields=steps.map((step,i)=>{
      const label=add(section,'label',undefined,'extension-option');
      const box=add(label,'input');
      box.type='checkbox';
      box.checked=page.checked[i]!;
      add(label,'span',step);
      return box;
    });
    const reload=button(section,'重新读取清单',host.reload);
    reload.hidden=true;
    for(const field of fields)field.addEventListener('change',async()=>{
      const values=fields.map(el=>el.checked);
      // A missing receipt leaves the revision unknown. Require a fresh read
      // before a further edit. Do not automatically replay the whole list.
      const buttons=[...view.querySelectorAll('button')];
      const focused=document.activeElement===field;
      view.setAttribute('aria-busy','true');
      for(const el of [...fields,...buttons])el.disabled=true;
      const ok=await host.save(values);
      if(!view.isConnected)return;
      view.removeAttribute('aria-busy');
      if(!ok){
        for(const el of fields)el.indeterminate=true;
        meter.removeAttribute('value');
        count.textContent='待核对';
        reload.disabled=false;
        reload.hidden=false;
        reload.focus();
        return;
      }
      status(values);
      for(const el of [...fields,...buttons])el.disabled=false;
      if(focused&&document.activeElement===document.body)field.focus({preventScroll:true});
    });
  }
  const actions=add(view,'section',undefined,'extension-links');
  add(actions,'strong','常用操作');
  for(const [index,item] of manifest.actions.entries()){
    const name=(item.type==='draft'?'填入':'活动')+' · '+item.label;
    const b=button(actions,name,button=>host.invoke(item,button));
    if(item.type==='draft'&&item.preference){
      const choice=item.preference.choices[choices[index]!];
      if(choice){
        b.setAttribute('aria-label',name);
        add(b,'small',choice.label,'sub').title=item.preference.label;
      }
    }else if(item.type==='activity'){
      b.setAttribute('aria-label',name);
      add(b,'small',({attention:'待我处理',running:'进行中',history:'历史'})[item.lane],'sub');
    }
  }
}

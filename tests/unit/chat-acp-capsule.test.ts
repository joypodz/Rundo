import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';
import {acpSelectionReviewJs,mountAcpChooserJs} from '../../apps/web/src/chat/assets.ts';

const model={configId:'model',value:'provider/review'},effort={configId:'thought',value:'precise'};
const catalogId='ca'.repeat(32),revision='ed'.repeat(32);
function sample(){return {catalogId,expiresAt:4000,agentLabel:'接入 A',
  models:[{...model,name:'<img src=x>',current:true},{...model,value:'other',name:'另一模型',current:false}],
  efforts:[{...effort,name:'供应方命名',current:true}],effortModel:model};}
class Element{
  textContent='';disabled=false;hidden=false;children:Element[]=[];
  attributes:Record<string,string>={};callback?:()=>unknown;
  setAttribute(k:string,v:string){this.attributes[k]=v;}
  addEventListener(_:string,fn:()=>unknown){this.callback=fn;}
  append(e:Element){this.children.push(e);}
  contains(e:Element){return this.children.includes(e);}
  replaceChildren(){this.children=[];}
  querySelector(){return this.children[0];}
  focus(){}
  async click(){await this.callback?.();}
}
function fixture(){
  let now=1000,session={fake:false},gen=0,opened=true,editable=true;
  const fields=new Map<string,Element>(),el=(id:string)=>{if(!fields.has(id))fields.set(id,new Element());return fields.get(id)!;};
  const request=vi.fn().mockResolvedValue(sample()),finish=vi.fn();
  const view=runInNewContext('('+mountAcpChooserJs+')',{document:{createElement:()=>new Element()},Date:{now:()=>now}})(
    el,request,()=>({session,generation:gen}), (v:{session:object;generation:number})=>opened&&v.session===session&&v.generation===gen,
    ()=>editable,finish);
  return {view,el,request,finish,close(){opened=false;gen++;view.close();},reopen(){opened=true;view.availability(true);},
    expire(){now=5000;},durable(){editable=false;view.sync();},logout(){session={fake:false};view.reset();opened=false;gen++;view.close();},
    fake(){session={fake:true};view.availability(true);}};
}

it('does not discover on mount/open; sends IDs, not labels, and only offers the reported current model’s efforts',async()=>{
  const f=fixture();f.view.availability(false);expect(f.el('acp').hidden).toBe(true);
  await f.el('acp-probe').click();f.reopen();expect(f.request).not.toHaveBeenCalled();
  await f.el('acp-probe').click();expect(f.request).toHaveBeenCalledTimes(1);
  expect(f.el('acp-models').children.map(i=>i.textContent)).toEqual(['接入 A · <img src=x>','接入 A · 另一模型']);
  expect(f.el('acp-efforts').hidden).toBe(true);expect(f.view.read()).toBeUndefined();
  await f.el('acp-models').children[0]!.click();expect(f.finish).not.toHaveBeenCalled();
  expect(f.el('acp-efforts').children.map(i=>i.textContent)).toEqual(['供应方命名']);
  await f.el('acp-efforts').children[0]!.click();f.close();
  expect(f.view.read()).toEqual({catalogId,model,effort});
  f.reopen();await f.el('acp-models').children[1]!.click();
  expect(f.el('acp-efforts').hidden).toBe(true);expect(f.view.read()).toEqual({catalogId,model:{...model,value:'other'}});
  await f.el('acp-default').click();expect(f.view.read()).toBeUndefined();
});

it('invalidates old and detached controls, never falls back to default on expiry/revocation, and blocks edits during receipt reconciliation',async()=>{
  const f=fixture();f.reopen();await f.el('acp-probe').click();
  const detached=f.el('acp-models').children[0]!;
  await detached.click();f.close();f.reopen();await detached.click();
  await f.el('acp-efforts').children[0]!.click();f.expire();
  expect(()=>f.view.read()).toThrow();f.view.availability(false);expect(()=>f.view.read()).toThrow();
  f.durable();await f.el('acp-default').click();expect(()=>f.view.read()).toThrow();
  f.logout();expect(f.view.read()).toBeUndefined();expect(f.el('acp').hidden).toBe(true);
  f.fake();expect(f.el('acp-probe').hidden).toBe(true);
});

it('rejects partial or stale inventories; a late response cannot reappear after closing or switching owner',async()=>{
  const f=fixture();f.reopen();f.request.mockResolvedValueOnce({...sample(),effortModel:{...model,value:'other'}});
  await f.el('acp-probe').click();expect(f.el('acp-models').children).toHaveLength(0);
  expect(f.el('acp-status').textContent).toContain('未取得');
  let resolve!:(x:ReturnType<typeof sample>)=>void;
  f.request.mockReturnValueOnce(new Promise(r=>{resolve=r;}));
  const pending=f.el('acp-probe').click();f.close();f.reopen();resolve(sample());await pending;
  expect(f.el('acp-models').children).toHaveLength(0);
  f.request.mockReturnValueOnce(new Promise(r=>{resolve=r;}));
  const old=f.el('acp-probe').click();f.logout();resolve(sample());await old;
  expect(f.el('acp-probe').hidden).toBe(true);expect(f.el('acp-models').children).toHaveLength(0);
  expect(f.view.read()).toBeUndefined();
});

it('approval reads only the immutable wire representation, not captions or a developer model setting',()=>{
  const text=runInNewContext('('+acpSelectionReviewJs+')');
  const pins={v:1,configurationRevision:revision,model,effort};
  expect(text(pins)).toBe('已固定模型：model = provider/review；推理程度：thought = precise。');
  expect(text({...pins,effort:undefined})).toContain('Agent 默认');
  expect(text(undefined)).toBe('');expect(text({...pins,effort:{...effort,configId:'model'}})).toBeNull();
  expect(text({...pins,model:{...model,value:'private\nvalue'}})).toBeNull();
  expect(text({...pins,configurationRevision:'not-a-revision'})).toBeNull();
  expect(text({...pins,model:{...model,name:'not a wire field'}})).toBeNull();
  expect(text({...pins,unexpected:true})).toBeNull();
});

it('rejects ambiguous current values and never mutates a selected wire object',async()=>{
  const f=fixture(),invalid=sample();invalid.models[1]!.current=true;
  f.reopen();f.request.mockResolvedValueOnce(invalid);
  await f.el('acp-probe').click();
  expect(f.el('acp-models').children).toHaveLength(0);
  await f.el('acp-probe').click();await f.el('acp-models').children[0]!.click();
  const wire=f.view.read();
  expect(Object.isFrozen(wire)).toBe(true);expect(Object.isFrozen(wire.model)).toBe(true);
  expect(wire.model).toEqual(model);
});

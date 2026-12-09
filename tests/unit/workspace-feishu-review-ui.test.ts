import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';
import {mountFeishuReviewsJs,runtimeHtml,runtimeJs} from '../../apps/web/src/workspace/assets.ts';

const listPath='/v1/runtime/tasks/feishu-followup-reviews';
const taskId='01000000-0000-4000-8000-000000000001',id='02000000-0000-4000-8000-000000000001';
const item={taskId,id,text:'<img src=x onerror=alert(1)>\n保留换行'};
const dismissPath='/v1/runtime/tasks/'+taskId+'/feishu-followup-reviews/'+id+'/dismiss';

class Element{
  dataset:Record<string,string>={};disabled=false;children:Element[]=[];textContent='';hidden=true;parent?:Element;
  readonly tag:string;readonly click:()=>Promise<void>;
  constructor(tag:string,click=async()=>{}){this.tag=tag;this.click=click;}
  append(...children:Element[]){children.forEach(node=>{node.parent=this;this.children.push(node);});}
  querySelectorAll(){return this.children.flatMap(row=>row.children.filter(cell=>'dismiss' in cell.dataset));}
  contains(child:Element){return this.children.includes(child);}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
  replaceChildren(){this.children=[];}
}
function fixture(request:ReturnType<typeof vi.fn>){
  const [section,list,status]=['section','ul','p'].map(tag=>new Element(tag));
  const choose=vi.fn(),doc={createElement:(tag:string)=>new Element(tag)};
  const button=(label:string,click:()=>Promise<void>)=>Object.assign(new Element('button',click),{textContent:label});
  const view=runInNewContext('('+mountFeishuReviewsJs+')',{document:doc})(section,list,status,request,choose,button);
  return {view,section,list,status,choose};
}
function defer<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}

it('mounts only for an advertised owner feature; no compose or worker action is available',async()=>{
  expect(runtimeHtml).toMatch(/<section id="feishu-review" hidden/);
  expect(runtimeJs).toContain('if(features.feishuFollowupReviews===true)feishuReviews=mountFeishuReviews');
  const request=vi.fn().mockResolvedValue({items:[item]});
  const {view,list,choose}=fixture(request);await view.refresh();
  const [detail,open,dismiss]=list.children[0]!.children;
  expect(detail!.children.map(n=>[n.tag,n.textContent])).toEqual([
    ['summary','任务 01000000 · 查看补充'],['p',item.text],
  ]);
  await view.refresh();expect(list.children[0]!.children[0]).toBe(detail);
  await open!.click();expect(choose.mock.calls).toEqual([[taskId]]);
  expect(request.mock.calls).toEqual([[listPath],[listPath]]);
  // Browsing another task cannot retarget the captured receipt.
  choose('another-task');
  const ack=defer<object>();request.mockReturnValueOnce(ack.promise).mockResolvedValue({items:[]});
  const first=dismiss!.click();await dismiss!.click();ack.resolve({dismissed:true});await first;
  await vi.waitFor(()=>expect(list.children).toHaveLength(0));
  expect(request.mock.calls.slice(2)).toEqual([[dismissPath,{}],[listPath]]);
});

it('a late GET cannot restore a dismissed receipt; owner change discards old reads and detached buttons',async()=>{
  const request=vi.fn().mockResolvedValue({items:[item]});const {view,list,section,status,choose}=fixture(request);
  await view.refresh();
  const [_,open,dismiss]=list.children[0]!.children;
  const old=defer<object>();request.mockReturnValueOnce(old.promise);
  const reading=view.refresh();
  request.mockResolvedValueOnce({dismissed:true}).mockResolvedValue({items:[]});
  await dismiss!.click();await vi.waitFor(()=>expect(status!.textContent).toBe('暂无待核对的补充。'));
  old.resolve({items:[item]});await reading;expect(list.children).toHaveLength(0);
  const later=defer<object>();request.mockReturnValueOnce(later.promise);const pending=view.refresh();
  view.close();later.resolve({items:[item]});await pending;
  await open!.click();await dismiss!.click();
  expect(section!.hidden).toBe(true);expect(status!.textContent).toBe('');expect(list.children).toHaveLength(0);
  expect(choose).not.toHaveBeenCalled();
  expect(request.mock.calls.filter(args=>args.length>1)).toEqual([[dismissPath,{}]]);
});

it('fails closed on malformed data and never retries an ambiguous write; stale acknowledgments cannot redraw a closed view',async()=>{
  const request=vi.fn().mockResolvedValue({items:[item]});const {view,status,list,section}=fixture(request);
  await view.refresh();const old=list.children[0]!.children[2]!;
  request.mockResolvedValueOnce({items:[{...item,taskId:'../../foreign/task'}]});
  await view.refresh();expect(list.children).toHaveLength(0);expect(status!.textContent).toContain('无法读取');
  await old.click();expect(request.mock.calls.every(args=>args.length===1)).toBe(true);
  await view.refresh();
  request.mockRejectedValueOnce(Error('network loss'));
  await list.children[0]!.children[2]!.click();
  await vi.waitFor(()=>expect(status!.textContent).toContain('1 条待核对消息'));
  const late=defer<object>();request.mockReturnValueOnce(late.promise);
  const pending=list.children[0]!.children[2]!.click(),count=request.mock.calls.length;
  view.close();late.resolve({dismissed:true});await pending;
  expect(request).toHaveBeenCalledTimes(count);expect(section!.hidden).toBe(true);expect(status!.textContent).toBe('');
  expect(request.mock.calls.filter(args=>args.length>1)).toEqual([[dismissPath,{}],[dismissPath,{}]]);
});

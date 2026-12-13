import {createRequire} from 'node:module';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';
import {runtimeCss,runtimeHtml,runtimeJs} from '../../apps/web/src/workspace/assets.ts';
import {mountPrivateSlackReviewsJs} from '../../apps/web/src/workspace/private-slack-review.ts';

const route='/v1/runtime/private-slack-rules';
const id='01000000-0000-4000-8000-000000000001';
const approvalId='02000000-0000-4000-8000-000000000001';
const row={id,state:'queued',approvalState:'pending'};
const review={...row,workspace:'registered-project',rawText:'<@BOT> /review-rules <img src=x onerror=alert(1)>\nKeep lines.',
  prompt:'<script>alert(1)</script>\nPRIVATE',approvalId,actionDigest:'a'.repeat(64),expiresAt:Date.now()+900_000,canApprove:true};
const preview=route+'/'+id;
const decision=preview+'/decision';
class Node {
  children:Node[]=[];textContent='';hidden=true;
  readonly tag:string;readonly click:()=>unknown;
  constructor(tag:string,click:()=>unknown=()=>{}){this.tag=tag;this.click=click;}
  append(...nodes:Node[]){this.children.push(...nodes);}
  replaceChildren(...nodes:Node[]){this.children=nodes;}
}
function mount(request:ReturnType<typeof vi.fn>){
  const section=new Node('section'),list=new Node('ul'),detail=new Node('div'),status=new Node('p');
  const button=(label:string,click:()=>unknown)=>Object.assign(new Node('button',click),{textContent:label});
  const ui=runInNewContext('('+mountPrivateSlackReviewsJs+')',{TextEncoder,document:{createElement:(tag:string)=>new Node(tag)}})
    (section,list,detail,status,request,button);
  const open=()=>list.children[0]!.children[0]!.click(),action=(label:string)=>detail.children.find(n=>n.textContent.startsWith(label));
  return {ui,section,list,detail,status,open,action};
}
function defer<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
it('requires an advertised owner Workspace feature and deliberate snapshot review; submits no source, credentials or prompt',async()=>{
  expect(runtimeHtml).toContain('<section id="private-slack-review" hidden');
  expect(runtimeJs).toContain("if(features.privateSlackReviews===true)privateSlackReviews=mountPrivateSlackReviews");
  const request=vi.fn().mockResolvedValueOnce({items:[row]}).mockResolvedValueOnce({review})
    .mockResolvedValueOnce({recorded:true}).mockResolvedValue({items:[]});
  const {ui,detail,open,action,status}=mount(request);
  await ui.refresh();
  expect(detail.hidden).toBe(true);expect(request.mock.calls).toEqual([[route]]);
  await open();
  expect(detail.children.filter(n=>n.tag==='pre').map(n=>n.textContent)).toEqual([review.rawText,review.prompt]);
  const approval=action('批准');expect(approval).toBeDefined();expect(action('拒绝')).toBeDefined();
  await approval!.click();await approval!.click();
  expect(request.mock.calls).toEqual([[route],[preview],[decision,{approvalId,actionDigest:review.actionDigest,decision:'approve'}],[route]]);
  expect(status.textContent).toContain('已记录');expect(detail.hidden).toBe(true);expect(detail.children).toEqual([]);
});
it('wrong physical registration leaves no approve action and an unclear receipt is never repeated automatically',async()=>{
  const request=vi.fn().mockResolvedValueOnce({items:[row]}).mockResolvedValueOnce({review:{...review,canApprove:false}})
    .mockRejectedValueOnce(Error('network loss')).mockResolvedValue({items:[row]});
  const {ui,open,action,status}=mount(request);
  await ui.refresh();await open();
  expect(action('批准')).toBeUndefined();expect(action('本机登记')).toBeDefined();
  const reject=action('拒绝');await reject!.click();await reject!.click();
  expect(status.textContent).toContain('未确认');
  expect(request.mock.calls.filter(([path])=>path===decision)).toEqual([[decision,{approvalId,actionDigest:review.actionDigest,decision:'reject'}]]);
});
it('owner change clears rendered text and late replies cannot restore it or enable a detached action',async()=>{
  const pending=defer<{review:typeof review}>(),request=vi.fn().mockResolvedValueOnce({items:[row]})
    .mockResolvedValueOnce({review}).mockReturnValueOnce(pending.promise);
  const {ui,open,action,detail,list,section}=mount(request);await ui.refresh();await open();
  const stale=action('批准'),inflight=open();
  ui.close();pending.resolve({review});await inflight;await stale!.click();
  expect(section.hidden).toBe(true);expect(detail.children).toEqual([]);expect(list.children).toEqual([]);
  expect(request.mock.calls).toEqual([[route],[preview],[preview]]);
});

it('renders only a bounded terminal summary as literal text and not as a new action',async()=>{
  for(const [state,summary,show] of [['succeeded','<b>verified</b>',true],['failed','已确认失败',true],
    ['running','never show this',false],['succeeded','成'.repeat(172),false]] as const){
    const terminalRow={...row,state,approvalState:'approved'};
    const request=vi.fn().mockResolvedValueOnce({items:[terminalRow]}).mockResolvedValueOnce({
      review:{...review,...terminalRow,summary,canApprove:false},
    });
    const {ui,open,detail,action}=mount(request);await ui.refresh();
    expect(detail.children).toEqual([]);await open();
    expect(detail.children.some(node=>node.tag==='h5'&&node.textContent==='已确认的运行摘要')).toBe(show);
    expect(detail.children.filter(node=>node.tag==='pre').map(node=>node.textContent))
      .toEqual([review.rawText,review.prompt,...(show?[summary]:[])]);
    expect(action('批准')).toBeUndefined();expect(action('拒绝')).toBeUndefined();
    expect(request.mock.calls).toEqual([[route],[preview]]);
  }
});

type Wire={request():{url():string;headers():Record<string,string>;postData():string|null};
  abort():Promise<void>;fulfill(response:{status:number;contentType:string;body:string}):Promise<void>};
const browserTool=process.env.RUNDO_BROWSER_TOOL,browserExecutable=process.env.RUNDO_BROWSER_EXECUTABLE;
if(browserTool&&browserExecutable)it('Chromium shows a private snapshot as inert text and writes its consent only on click',async()=>{
  const {chromium}=createRequire(join(browserTool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath:browserExecutable,headless:true,chromiumSandbox:true,
    args:['--no-proxy-server','--disable-background-networking']});
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage(),writes:unknown[]=[];
    const origin='http://127.0.0.1:19384',token='ab'.repeat(32);
    let advertised=true;
    await context.route('**/*',async(wire:Wire)=>{
      const req=wire.request(),url=new URL(req.url());if(url.origin!==origin)return wire.abort();
      const reply=(body:string,contentType='application/json',status=200)=>wire.fulfill({body,contentType,status});
      const json=(body:unknown)=>reply(JSON.stringify(body));
      if(url.pathname==='/')return reply(runtimeHtml,'text/html;charset=utf-8');
      if(url.pathname==='/assets/workspace.js')return reply(runtimeJs,'application/javascript;charset=utf-8');
      if(url.pathname==='/assets/workspace.css')return reply(runtimeCss,'text/css;charset=utf-8');
      if(req.headers().authorization!=='Bearer rundo-owner-'+token)return reply('{}','application/json',401);
      if(url.pathname==='/v1/runtime/tasks/features')return json({privateSlackReviews:advertised});
      if(url.pathname==='/v1/runtime/tasks')return json({items:[]});
      if(url.pathname===route)return json({items:writes.length?[]:[row]});
      if(url.pathname===preview)return json({review});
      if(url.pathname===decision){writes.push(JSON.parse(req.postData()??'null'));return json({recorded:true});}
      return reply('{}','application/json',404);
    });
    const errs:string[]=[];page.on('pageerror',(e:Error)=>errs.push(e.message));
    await page.goto(origin);
    const connect=async()=>{await page.locator('#token').fill(token);await page.locator('#connect button').click();};
    const panel=page.locator('#private-slack-review');
    expect(await panel.isVisible()).toBe(false);
    await connect();await panel.getByRole('button',{name:/待审批/}).click();
    const detail=page.locator('#private-slack-detail');
    // The click starts a separate authenticated preview request.
    await detail.locator('pre').nth(1).waitFor({state:'visible'});
    expect(await detail.locator('pre').allTextContents()).toEqual([review.rawText,review.prompt]);
    expect(await detail.locator('script,img').count()).toBe(0);
    expect(writes).toEqual([]);
    await detail.getByRole('button',{name:/批准此快照/}).click();
    await panel.getByText('已记录审核决定。').waitFor();
    expect(writes).toEqual([{approvalId,actionDigest:review.actionDigest,decision:'approve'}]);
    expect(await detail.isVisible()).toBe(false);
    advertised=false;
    await connect();await panel.waitFor({state:'hidden'});
    expect(await detail.locator('pre').count()).toBe(0);expect(errs).toEqual([]);
  }finally{await browser.close();}
},20_000);

import {createRequire} from 'node:module';
import {join} from 'node:path';
import {expect} from 'vitest';
import type {createRuntimeApp} from '../../../apps/server/src/runtime/app.ts';

type Wire={request():{url():string;method():string;headers():Record<string,string>;postData():string|null};
  abort():Promise<void>;fulfill(o:{status:number;headers:Record<string,string>;body:string}):Promise<void>};

// Exercise the shipped Workspace and real Hono auth/ledger. Chromium's requests never leave this fixture.
export async function proveImAssociationBrowser(app:ReturnType<typeof createRuntimeApp>['app'],token:string,source:string,candidate:string){
  const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
  if(!tool||!executablePath)return;
  const origin='http://127.0.0.1:19379',base='/v1/runtime/tasks',path=base+'/'+source+'/im-association-preview';
  const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,args:['--no-proxy-server','--disable-background-networking']});
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    const writes:string[]=[],errs:string[]=[];let reads=0,details=0,deny=false;
    page.on('pageerror',(e:Error)=>errs.push(e.message));
    await context.route('**/*',async(w:Wire)=>{
      const req=w.request(),url=new URL(req.url());if(url.origin!==origin){await w.abort();return;}
      const method=req.method(),headers={...req.headers()};
      if(method!=='GET')writes.push(url.pathname);
      if(url.pathname===path)reads++;
      if(url.pathname===base+'/'+candidate){
        expect(headers.authorization).toBe('Bearer rundo-owner-'+token);details++;
        if(deny)headers.authorization='Bearer invalid'; // verify navigation has no preview-only back door
      }
      const response=await app.request(url.href,{method,headers,...(method==='GET'?{}:{body:req.postData()})});
      await w.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
    });
    await page.goto(origin);
    const box=page.locator('#im-association-preview');
    expect(await box.isVisible()).toBe(false);
    await page.locator('#token').fill(token);await page.locator('#connect button').click();
    const select=async(id:string)=>page.locator('#inbox').getByRole('button',{name:new RegExp(id.slice(0,8))}).click();
    await select(source);
    const lookup=box.getByRole('button',{name:'查看跨渠道关联候选'}),open=box.getByRole('button',{name:'打开候选任务'});
    await lookup.waitFor();expect(reads).toBe(0);expect(details).toBe(0);
    await lookup.click();await open.waitFor();
    expect(await box.textContent()).toContain('原任务：Slack '+source+'；候选任务：飞书 '+candidate);
    expect(await box.textContent()).not.toMatch(/private |WEB-17|cookie|Bearer/);expect(details).toBe(0);
    await open.click();
    await page.locator('#external-request').getByText('private Feishu prompt',{exact:false}).waitFor();
    expect(await page.locator('#phase').textContent()).toContain('等待审批');expect(details).toBeGreaterThan(0);expect(reads).toBe(2);
    await select(source);await lookup.click();await open.waitFor();
    deny=true;const denied=page.waitForResponse((resp:{url():string;status():number})=>resp.url()===origin+base+'/'+candidate&&resp.status()===401);
    await open.click();await denied;
    expect(await page.locator('#task').isVisible()).toBe(false);
    expect(writes).toEqual([]);expect(errs).toEqual([]);
  }finally{await browser.close();}
}

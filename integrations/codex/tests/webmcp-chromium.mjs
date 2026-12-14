// Actual Chromium WebMCP, not a Codex Desktop or model test. The route serves
// only local source via Playwright and does not start a network listener.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env;
if(!tool||!executablePath)throw Error('Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE.');
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,
  args:['--enable-features=WebMCP','--enable-blink-test-features','--disable-background-networking']});
try{
  const source=await readFile(new URL('../src/page-dispatch.mjs',import.meta.url),'utf8');
  const page=await browser.newPage();
  const origin='http://127.0.0.1:8341';
  await page.route('**/*',route=>{
    const url=route.request().url();
    if(url===origin+'/index')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Rundo WebMCP</title>'});
    if(url===origin+'/page-dispatch.mjs')return route.fulfill({contentType:'text/javascript',body:source});
    return route.abort();
  });
  await page.goto(origin+'/index');
  const result=await page.evaluate(async()=>{
    const {pageDispatch}=await import('/page-dispatch.mjs');
    const context=document.modelContext;
    if(!context?.getTools||!context?.executeTool)throw Error('Actual Chromium WebMCP API unavailable');
    let text,live=true;
    const view=pageDispatch({modelContext:()=>context,eligible:()=>live,
      onDraft:value=>{text=value;},onMode(){},updateContext(){}});
    view.sync();
    const [tool]=await context.getTools();
    if(tool?.name!=='rundo_dispatch')throw Error('Native registry did not expose rundo_dispatch');
    const output=await context.executeTool(tool,{text:'合成草稿，不执行'});
    const staged=text;
    live=false;view.sync();
    const remaining=await context.getTools();
    return {staged,output,remaining:remaining.length,removed:text===undefined};
  });
  assert.equal(result.staged,'合成草稿，不执行');
  assert.match(JSON.stringify(result.output),/draft_pending_confirmation/);
  assert.equal(result.remaining,0);
  assert.equal(result.removed,true);
  console.log('PASS actual Chromium WebMCP registry, execution and revocation (host/model not Codex).');
}finally{await browser.close();}

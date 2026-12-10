import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {withWebReceiptLab} from '../helpers/web-receipt-lab.ts';

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(!tool||!executablePath)throw Error('Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE to local Playwright/Chromium paths.');
const {chromium}=createRequire(join(tool,'receipt-proof.cjs'))('playwright-core');
await withWebReceiptLab(async lab=>{
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
    args:['--no-proxy-server','--disable-background-networking']});
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    // Render the actual served app over HTTP, without intercepting responses or injecting JS.
    await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
      new URL(route.request().url()).origin===lab.url?route.continue():route.abort());
    page.setDefaultTimeout(10_000);
    await page.goto(lab.url+'/chat');
    await page.locator('#chat-token').fill(lab.localTestToken);
    await page.locator('#chat-connect button').click();
    await lab.blockWorker();
    await page.locator('#chat-message').fill('receipt while worker is busy');
    await page.locator('#chat-delegate').click();
    await page.getByText('正在等待你确认执行。',{exact:true}).waitFor();
    assert.equal(lab.workerStillBlocked(),true);
    await lab.releaseWorker();
    await lab.revokeLastNodeAndBlockProbe();
    await page.locator('#chat-new').click();
    await page.locator('#chat-message').fill('receipt without an available local executor');
    await page.locator('#chat-delegate').click();
    await page.getByText('接单时尚未确认可用的本机 Agent。任务仍保留，请检查工作台中的 Agent 接入。',{exact:true}).waitFor();
    assert.equal(lab.probeStillBlocked(),true);assert.equal(lab.binds.length,1);
    await lab.releaseProbe();
    console.log('Chromium: busy-worker approval receipt and unavailable-local-Agent guidance displayed before the corresponding barriers opened.');
  }finally{await browser.close();}
});

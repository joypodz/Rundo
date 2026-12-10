import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
if(!tool||!executablePath)throw Error('Supply paths to local Playwright/Chromium in RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE.');
const {chromium}=createRequire(join(tool,'turn-cap-proof.cjs'))('playwright-core');
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-ui-turn-cap-'))),home=join(root,'home'),workspace=join(root,'workspace');
let server:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
const peer=fileURLToPath(new URL('../helpers/acp-followup-cap-peer.mjs',import.meta.url));
try{
  await mkdir(workspace);await initLocalToken(home);
  server=await startLocalRuntime({owner:'owner',tenant:'fixture',directory:home,port:0,agent:{workspace:'default',
    root:workspace,executable:await realpath(process.execPath),args:[peer,root,'normal'],maxFollowupTurns:1}});
  const url=server.url,browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
    args:['--no-proxy-server','--disable-background-networking']});
  try{
    const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
    await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
      new URL(route.request().url()).origin===url?route.continue():route.abort());
    page.setDefaultTimeout(10_000);
    await page.goto(url);await page.locator('#token').fill(await readLocalToken(home));await page.locator('#connect button').click();
    await page.locator('#prompt').fill('source');await page.locator('#submit-button').click();await page.locator('#start').click();
    await page.locator('#followup-cap').filter({hasText:'已确认追加 0 / 1 轮'}).waitFor();
    await page.locator('#followup-text').fill('extra');await page.locator('#followup-submit').click();
    const approved=page.waitForResponse((res:{url():string;status():number})=>/\/followups\/[^/]+\/approval$/.test(res.url())&&res.status()===200);
    await page.getByRole('button',{name:'批准这条后续消息'}).click();await approved;
    await writeFile(join(root,'finish-1'),'release');
    await page.locator('#followup-cap').filter({hasText:'已确认追加 1 / 1 轮'}).waitFor();
    assert.match(await page.locator('#followup-cap').textContent(),/不限制 Agent 内部工具、推理或费用/);
    assert.equal(await page.locator('#followup').isHidden(),true);
    assert.deepEqual((await readFile(join(root,'observed'),'utf8')).trim().split('\n'),['prompt:source','prompt:extra']);
    await writeFile(join(root,'finish-2'),'release');
    console.log('Chromium verified the confirmed per-run turn count, exhausted input and scope disclosure over real loopback HTTP.');
  }finally{await browser.close();}
}finally{await server?.close();await rm(root,{recursive:true,force:true});}

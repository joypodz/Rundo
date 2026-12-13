import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {Script} from 'node:vm';

test('Web demo isolates existing configuration, starts a Mock-only API and removes its own temporary data',
  {timeout:12_000,skip:process.platform==='win32'},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'rundo-demo-existing-')),existing=join(directory,'existing');
  await mkdir(existing);await writeFile(join(existing,'local.token'),'old private fixture');
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const entry=fileURLToPath(new URL('../../../tests/helpers/web-demo.ts',import.meta.url));
  const fixtureToken='old-fixture-must-not-be-inherited-0123456789';
  const child=spawn(process.execPath,[entry,'--project-sample'],{
    env:{PATH:'/usr/bin:/bin',HOME:directory,RUNDO_DATA_DIR:existing,RUNDO_PREVIEW_TOKEN:fixtureToken,
      RUNDO_STORAGE_BACKEND:'postgres',RUNDO_POSTGRES_URL:'never used fixture',RUNDO_MOCK_CHANNEL_SECRET:'ignored secret',
      RUNDO_WEB_ASSETS:'invalid inherited setting'},stdio:['ignore','pipe','pipe'],
  });
  const exited=once(child,'exit');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}});
  let combined='';
  const ready=Promise.withResolvers<{url:string;tokenFile:string;thread:string;workbookPath:string}>();
  child.stdout.on('data',buffer=>{
    combined+=String(buffer);
    const url=/Web 演练：(http:\/\/127\.0\.0\.1:\d+\/__test\/workspace)\n/.exec(combined)?.[1];
    const tokenFile=/本次预览令牌文件：([^\n]+)\n/.exec(combined)?.[1];
    const thread=/可查的 Slack 合成线程：(CFIXTURE:[0-9]+\.000001)\n/.exec(combined)?.[1];
    const workbookPath=/可选的本机合成 XLSX：([^\n]+)\n/.exec(combined)?.[1];
    if(url&&tokenFile&&thread&&workbookPath)ready.resolve({url,tokenFile,thread,workbookPath});
  });
  const {url,tokenFile,thread,workbookPath}=await Promise.race([ready.promise,exited.then(()=>{throw Error('Demo exited early');})]);
  assert.doesNotMatch(combined,new RegExp(fixtureToken));
  assert.match(combined,/^聊天演练：http:\/\/127\.0\.0\.1:\d+\/chat\nWeb 演练：/);
  const token=(await readFile(tokenFile,'utf8')).trim();
  assert.match(token,/^[0-9a-f]{64}$/);
  assert.notEqual(token,fixtureToken);
  const page=await fetch(url,{signal:AbortSignal.timeout(1500)});
  assert.equal(page.status,200);
  assert.match(await page.text(),/Rundo Web Channel/);
  const chat=await fetch(new URL('/chat',url),{signal:AbortSignal.timeout(1500)});
  assert.equal(chat.status,200);
  assert.equal(chat.headers.get('cache-control'),'no-store');
  assert.match(chat.headers.get('content-security-policy')??'',/form-action 'none'/);
  const shell=await chat.text();
  assert.match(shell,/查看进展或创建任务/);
  assert.match(shell,/id="chat-send"[^>]*aria-label="发送消息"/);
  assert.equal(shell.split('<form id="chat-form"')[1]?.split('</form>')[0]?.match(/type="submit"/g)?.length,1);
  assert.match(shell,/id="chat-activity"/);
  assert.doesNotMatch(shell,/id="chat-(?:delegate|agent-mode|local-mode)"/);
  assert.match(shell,/href="\/__test\/workspace"/);
  assert.doesNotMatch(shell,/workspace-grid|web-token|[a-f0-9]{64}/);
  const script=await fetch(new URL('/chat.js',url),{signal:AbortSignal.timeout(1500)});
  assert.equal(script.status,200);
  new Script(await script.text());
  const sample=await fetch(new URL('/v1/mock/channels/slack/preview?thread='+encodeURIComponent(thread),url),{
    signal:AbortSignal.timeout(1500),headers:{authorization:'Bearer '+token},
  });
  assert.equal(sample.status,200);
  const preview=await sample.json() as {thread:string;pending:unknown[];ready:unknown[];review:unknown[]};
  assert.equal(preview.thread,thread);
  assert.equal(preview.pending.length,1);
  assert.deepEqual(preview.ready,[]);
  assert.deepEqual(preview.review,[]);
  const local=(path:string,body?:unknown)=>fetch(new URL(path,url),{
    method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(1500),
    headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const aliases=await local('/v1/mock/local-workspace-aliases');
  assert.equal(aliases.status,200);
  assert.deepEqual(await aliases.json(),{mockOnly:true,workspaces:[{alias:'demo-workspace',state:'available'}]});
  assert.equal((await local('/v1/mock/local-workspace-aliases',{})).status,404);
  const picks=(await (await local('/v1/mock/web-project-artifacts?projectId=demo-project')).json()) as
    {artifacts:{name:string;ref:string;bytes:number}[]};
  assert.equal(picks.artifacts.length,2);
  const capsule=picks.artifacts.find(item=>item.name==='capsule.txt')!;
  const report=picks.artifacts.find(item=>item.name==='demo-report.md')!;
  assert.ok(capsule&&report);
  const inbox=await (await local('/v1/web/inbox')).json() as {groups:{tasks:{id:string}[]}[];pendingPlans:{id:string;revision:number}[]};
  assert.equal(inbox.groups[0]!.tasks.length,1);
  assert.equal(inbox.pendingPlans.length,1);
  assert.equal(inbox.pendingPlans[0]!.revision,1);
  const notes=await (await local('/v1/tasks/'+inbox.groups[0]!.tasks[0]!.id+'/artifacts/'+report.ref.slice(11)+'/annotations')).json() as
    {notes:{quote:string;note:string}[]};
  assert.equal(notes.notes[0]!.quote,'合成报告');
  const workbook=await fetch(new URL('/v1/mock/workbook-preview',url),{
    method:'POST',signal:AbortSignal.timeout(1500),headers:{authorization:'Bearer '+token,'content-type':'application/octet-stream'},
    body:new Uint8Array(await readFile(workbookPath)),
  });
  assert.equal(workbook.status,200);
  assert.equal((await workbook.json() as {sheet:string}).sheet,'合成样表');
  const catalog=await (await local('/v1/mock/agents')).text();
  assert.match(catalog,/demo-agent/);
  assert.doesNotMatch(catalog,/example.invalid|never-dispatched/);
  const using=await local('/v1/mock/web-referenced-task',{
    requestId:'501e5738-43cf-4c5e-9e7e-60072d539ba4',projectId:'demo-project',mode:'manual',agent:'demo-agent',
    prompt:'verify scope only',artifactRefs:[capsule.ref],
  });
  assert.equal(using.status,201);
  const linked=(await using.json() as {task:{id:string;text:string;approval:{state:string};agentPreference:string;driverId:string}}).task;
  assert.equal(linked.text,'verify scope only');
  assert.equal(linked.approval.state,'pending');
  assert.equal(linked.agentPreference,'demo-agent');
  assert.equal(linked.driverId,'preview-mock');
  const context=await local('/v1/mock/web-project-tasks/'+linked.id+'/context');
  assert.deepEqual(await context.json(),{artifacts:[capsule]});
  const api=await fetch(new URL('/v1/tasks',url),{method:'POST',signal:AbortSignal.timeout(1500),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({channel:'web',installation:'preview',thread:'web-console',messageId:'demo-fixture',text:'synthetic only'}),
  });
  assert.equal(api.status,201);
  assert.equal((await api.json() as {task:{approval:{state:string}}}).task.approval.state,'pending');
  child.kill('SIGTERM');assert.deepEqual(await exited,[0,null]);
  await assert.rejects(stat(dirname(tokenFile)));
  await assert.rejects(stat(workbookPath));
  assert.equal(await readFile(join(existing,'local.token'),'utf8'),'old private fixture');
});

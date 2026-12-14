// The installed plugin can be checked by specifying RUNDO_PLUGIN_PROOF_ROOT.
// All state and credentials below are synthetic. Never print the development URL or pairing code.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {startup} from './helpers/client.mjs';

const cwd=fileURLToPath(new URL('../../../',import.meta.url));
if(!['linux','darwin'].includes(process.platform))throw Error('Requires a PTY with script(1) and Unix sockets');
const home=await mkdtemp(join(await realpath(tmpdir()),'rd-'));
const view=randomUUID().replaceAll('-','');
let service,plugin,closed,log='';
async function observe(pattern,stage){
  for(let i=0;i<300;i++){
    const found=pattern.exec(log);
    if(found)return found;
    if(service.exitCode!==null||service.signalCode!==null)break;
    await delay(50);
  }
  throw Error('Could not confirm '+stage+' in the isolated terminal');
}
try{
  plugin=await startup(home,process.env.RUNDO_PLUGIN_PROOF_ROOT);
  assert.equal((await plugin.call('home')).items,undefined);
  assert.deepEqual(await plugin.call('status',{view}),{ok:false});
  const command=process.argv[2]==='--node'?['node','scripts/dev.mjs','--driver=fake']:['pnpm','--silent','dev','--driver=fake'];
  const args=process.platform==='darwin'?['-q','/dev/null',...command]:
    ['-q','-c',command.join(' '),'/dev/null'];
  // Darwin's script(1) rejects Node socketpair fds. Give it ordinary pipes.
  service=spawn('/bin/sh',['-c','/bin/cat | /usr/bin/script "$@" | /bin/cat','pty',...args],{cwd,stdio:['pipe','pipe','ignore'],env:{
    HOME:home,TMPDIR:home,LANG:'C.UTF-8',PATH:process.env.PATH,TERM:'dumb',
    npm_config_offline:'true',pnpm_config_verify_deps_before_run:'warn',TURBO_TELEMETRY_DISABLED:'1'}});
  closed=once(service,'close');
  service.stdout.setEncoding('utf8');
  service.stdout.on('data',chunk=>{log=(log+chunk).slice(-12000);});
  await observe(/d 配对或断开桌面/,'development entry');
  const [,url,grant]=await observe(/(http:\/\/127\.0\.0\.1:\d+)\/chat#rundo-dev=([0-9a-f]{48})/,'synthetic login');
  const auto=process.argv.includes('--auto');
  if(auto){
    let pending;
    for(let i=0;i<30;i++){
      pending=await plugin.call('auto',{view});
      if(pending.state==='pending')break;
      await delay(100);
    }
    assert.match(pending.fingerprint,/^[0-9a-f]{12}$/);
    assert.deepEqual(await plugin.call('status',{view}),{ok:false});
    assert.match(log,new RegExp(pending.fingerprint));
    service.stdin.write('t');
    await observe(/已信任此插件/,'terminal trust confirmation');
    assert.deepEqual(await plugin.call('auto',{view}),{ok:true,items:[],chat:true});
    assert.deepEqual(await plugin.call('disconnect',{view}),{ok:true});
    await observe(/Rundo 桌面连接已关闭/,'first disconnect');
    const fresh=randomUUID().replaceAll('-','');
    assert.deepEqual(await plugin.call('auto',{view:fresh}),{ok:true,items:[],chat:true});
    service.stdin.write('x');
    await observe(/已撤销当前工作区/,'terminal revocation');
    assert.deepEqual(await plugin.call('status',{view:fresh}),{ok:false});
    assert.match((await plugin.call('auto',{view:fresh})).fingerprint,/^[0-9a-f]{12}$/);
    console.log('PASS first auto request denied until terminal confirmation; fresh view reconnects; revocation requires new trust.');
    process.exitCode=0;
  }else{
  service.stdin.write('d');
  const [,raw]=await observe(/Rundo 桌面配对码 (\d{4} \d{4} \d{4})/,'desktop pairing');
  const code=raw.replaceAll(' ','');
  assert.deepEqual(await plugin.call('pair',{view,code}),{ok:true,items:[],chat:true});
  const login=await fetch(url+'/v1/runtime/dev/connect',{method:'POST',headers:{origin:url,'sec-fetch-site':'same-origin','content-type':'application/json'},
    body:JSON.stringify({code:grant}),redirect:'error'});
  assert.equal(login.status,200);
  const {token,fake}=await login.json();
  assert.equal(fake,true);
  const res=await fetch(url+'/v1/runtime/tasks',{method:'POST',headers:{origin:url,'sec-fetch-site':'same-origin','content-type':'application/json',
    authorization:'Bearer rundo-owner-'+token},body:JSON.stringify({messageId:randomUUID(),text:'never expose this body'}),redirect:'error'});
  assert.equal(res.status,201);
  const {task}=await res.json();
  await delay(240);
  const feed=await plugin.call('status',{view}),target=feed.items[0].target;
  assert.match(target,/^[a-f0-9]{32}$/);
  assert.notEqual(target,task.id.replaceAll('-',''));
  assert.deepEqual(feed,{ok:true,items:[{ref:task.id.slice(0,8),state:'queued',stopping:false,attention:'task',target}],chat:true});
  assert.deepEqual(await plugin.call('status',{view:randomUUID().replaceAll('-','')}),{ok:false});
  service.stdin.write('d');
  await observe(/Rundo 桌面连接已关闭/,'operator disconnection');
  assert.deepEqual(await plugin.call('status',{view}),{ok:false});
  assert.deepEqual(await plugin.call('pair',{view,code}),{ok:false});
  console.log(command[0]+' PTY → fake dev entry → local MCP pairing → one scoped pending status → terminal revocation passed.');
  }
}finally{
  if(service&&service.exitCode===null&&service.signalCode===null){
    service.stdin.end('q');
    if(!await Promise.race([closed.then(()=>true),delay(5000,false,{ref:false})])){service.kill('SIGTERM');await closed;}
  }
  await plugin?.close();
  await rm(home,{recursive:true,force:true});
}

import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {chmod,copyFile,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {createServer,type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach,beforeEach,expect,it} from 'vitest';

const entry=fileURLToPath(new URL('../../apps/server/src/production-plugin-cli.ts',import.meta.url));
const example=new URL('../helpers/plugins/synthetic-channel.mjs',import.meta.url);
const sha=(source:Buffer|string)=>createHash('sha256').update(source).digest('hex');
const fixture=(provider='synthetic-channel:inbound')=>JSON.stringify({v:1,provider,channel:'slack',sample:4});
const supportsIsolation=process.platform==='linux'&&spawnSync('/usr/bin/unshare',
  ['--user','--map-root-user','--net','--pid','--fork','--kill-child=SIGKILL','--','/usr/bin/bwrap',
   '--die-with-parent','--new-session','--cap-drop','ALL','--ro-bind','/lib','/lib','--ro-bind-try','/lib64','/lib64',
   '--ro-bind','/usr/lib','/usr/lib','--ro-bind-try','/usr/lib64','/usr/lib64','--ro-bind',process.execPath,'/node',
   '--remount-ro','/','--','/node','--permission','-e','process.exit(0)'],
  {env:{},stdio:'ignore',timeout:3_000}).status===0;
let dir:string,file:string,hash:string;
beforeEach(async()=>{
  dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-channel-preflight-')));
  file=join(dir,'synthetic-channel.mjs');await copyFile(example,file);hash=sha(await readFile(file));
});
afterEach(async()=>{await rm(dir,{recursive:true,force:true});});

async function cli(provider='synthetic-channel:inbound',body=fixture(provider),pin=hash){
  const child=spawn(process.execPath,[entry,'--verify-channel',provider,pin],{env:{
    RUNDO_PLUGINS_DIR:dir,RUNDO_SYNTHETIC_SENTINEL:'never-print-this'},stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data',data=>{stdout+=data;});child.stderr.on('data',data=>{stderr+=data;});
  child.stdin.on('error',()=>{});child.stdin.end(body);
  const [code,signal]=await once(child,'close');
  return {stdout,stderr,code,signal};
}
const out=(verdict:'pass'|'mismatch'|'refused')=>({stdout:verdict+'\n',stderr:'',code:verdict==='pass'?0:1,signal:null});

it('invokes only the pinned provider through the CLI without relaying plugin logs, or refuses without isolation',async()=>{
  // If discovery ever scans/evaluates siblings, this valid selected provider stops working.
  await writeFile(join(dir,'other.mjs'),'throw Error("never import a sibling");');
  expect(await cli()).toEqual(out(supportsIsolation?'pass':'refused'));
  const wrong='synthetic-channel:wrong-scope';
  for(const sample of [4,2,3])
    expect(await cli(wrong,JSON.stringify({v:1,provider:wrong,channel:'slack',sample}))).toEqual(out(supportsIsolation?'mismatch':'refused'));
  expect(await cli('synthetic-channel:declined')).toEqual(out('refused'));
  expect(await cli('synthetic-channel:interrupted')).toEqual(out('refused'));
  expect(await cli('synthetic-channel:missing')).toEqual(out('refused'));
});
it('rejects other provider bindings, non-synthetic fields, oversized input and wrong pins',async()=>{
  expect(await cli('synthetic-channel:inbound',fixture('other:inbound'))).toEqual(out('refused'));
  expect(await cli(undefined,fixture().replace('}',',"token":"not-a-real-credential"}'))).toEqual(out('refused'));
  expect(await cli(undefined,' '.repeat(513)+fixture())).toEqual(out('refused'));
  expect(await cli(undefined,fixture(),'0'.repeat(64))).toEqual(out('refused'));
});
it.skipIf(process.platform==='win32')('rejects symbolic links and group-writable entries even when the pin matches',async()=>{
  await chmod(file,0o666);expect(await cli()).toEqual(out('refused'));
  const different=join(dir,'copy.mjs');await copyFile(file,different);await chmod(different,0o600);
  await rm(file);await symlink(different,file);expect(await cli()).toEqual(out('refused'));
});
it.skipIf(!supportsIsolation)('keeps the synthetic receiver off the host loopback and cannot read sibling imports',async()=>{
  let connections=0;const server=createServer(socket=>{connections++;socket.end();});
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const port=(server.address() as AddressInfo).port;
    const source=`import {createConnection} from 'node:net';
      export default {id:'synthetic-channel',apiVersion:1,setup(c){c.registerChannel('inbound',{async receive(request){
        const socket=createConnection({host:'127.0.0.1',port:${port}});
        const escaped=await new Promise(resolve=>{socket.once('connect',()=>resolve(true));socket.once('error',()=>resolve(false));
          socket.setTimeout(400,()=>resolve(false));});socket.destroy();if(escaped)return;
        const {principal,event}=await request.json();return {principal,event};
      }});}};`;
    await writeFile(file,source);expect(await cli(undefined,fixture(),sha(source))).toEqual(out('pass'));expect(connections).toBe(0);
    const linked="import './dependency.mjs';\n"+source;
    await writeFile(join(dir,'dependency.mjs'),'export {};');await writeFile(file,linked);
    expect(await cli(undefined,fixture(),sha(linked))).toEqual(out('refused'));
  }finally{if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
it.skipIf(!supportsIsolation)('refuses a stuck receiver and never accepts arbitrary output as a successful receipt',async()=>{
  const make=(receive:string)=>`export default {id:'synthetic-channel',apiVersion:1,setup(c){
    c.registerChannel('inbound',{async receive(request){${receive}}});}};`;
  const noisy=make("process.stdout.write('synthetic-private'.repeat(40));const {principal,event}=await request.json();return {principal,event};");
  await writeFile(file,noisy);expect(await cli(undefined,fixture(),sha(noisy))).toEqual(out('refused'));
  const stuck=make("await new Promise(()=>setInterval(()=>{},100));");
  await writeFile(file,stuck);expect(await cli(undefined,fixture(),sha(stuck))).toEqual(out('refused'));
},15_000);

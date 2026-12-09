import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,realpath,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {inspectAcpV1} from '../packages/agent-drivers/src/acp/probe.ts';
import {JsonLineRpc} from '../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {classifyQoderInitializeFailure} from './fixtures/qoder-initialize-outcome.ts';

const version='1.1.107';
const sha512='8jbvKl7K9FdtsnuoSzEjkaMnyRHAJmZZz3bA/wr2tICnty/M1vx3XWF/CkqniZWnMOHGtSWVeZFujkUDNeCQmg==';
const usage='用法：node scripts/qoder-offline-initialize-proof.ts --isolated-runner (--preflight | --archive /绝对/固定版本.tgz [--v2])';
const runner=fileURLToPath(new URL('./qoder-offline-isolation.sh',import.meta.url));
const env={PATH:'/usr/sbin:/usr/bin:/bin',LANG:'C.UTF-8'};
const unshare='/usr/bin/unshare';
const maxArchiveBytes=70*1024*1024;
const exec=promisify(execFile);
const preflight=String.raw`
const fs=require('node:fs'),assert=require('node:assert/strict');
const status=fs.readFileSync('/proc/self/status','utf8');
assert.match(status,/^CapEff:\s+0+$/m);
assert.match(status,/^CapBnd:\s+0+$/m);
assert.match(status,/^NoNewPrivs:\s+1$/m);
assert.notEqual(fs.statSync('/proc/self/ns/net',{bigint:true}).ino.toString(),process.argv[2]);
assert.ok(fs.readFileSync('/proc/net/dev','utf8').split('\n').slice(2).filter(Boolean).every(line=>line.trim().startsWith('lo:')));
assert.equal(fs.readFileSync('/proc/net/route','utf8').trim().split('\n').length,1);
for(const path of ['/workspace','/home/agent','/root','.git','/etc/resolv.conf','/opt/codex'])
  assert.equal(fs.existsSync(path),false);
assert.equal(process.cwd(),'/work');
assert.equal(process.env.HOME,'/home');
assert.equal(process.env.QODER_CONFIG_DIR,'/config');
assert.deepEqual(Object.keys(process.env).sort(),['HOME','LANG','PATH','QODER_CONFIG_DIR','TMPDIR','XDG_CACHE_HOME','XDG_CONFIG_HOME'].sort());
assert.deepEqual(fs.readdirSync('/home'),[]);
`;

async function sealedArchive(path:string){
  if(!isAbsolute(path)||/[\x00-\x1f\x7f]/.test(path)||await realpath(path).catch(()=>undefined)!==path)
    throw Error('请选择经核对的官方固定版本包。');
  const info=await lstat(path);
  if(!info.isFile()||info.size<1||info.size>maxArchiveBytes)throw Error('固定版本包大小或类型不符。');
  // Capture verified bytes once; tar does not read from the original path again.
  const digest=createHash('sha512'),chunks:Buffer[]=[];let bytes=0;
  for await(const chunk of createReadStream(path)){
    bytes+=chunk.length;
    if(bytes>maxArchiveBytes)throw Error('固定版本包大小不符。');
    chunks.push(chunk);digest.update(chunk);
  }
  if(digest.digest('base64')!==sha512)throw Error('固定版本包 SHA-512 不符。');
  return Buffer.concat(chunks,bytes);
}

async function main(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){console.log(usage);return;}
  const only=args.length===2&&args[1]==='--preflight';
  const v2=args.length===4&&args[3]==='--v2';
  if(args[0]!=='--isolated-runner'||(!only&&((!v2&&args.length!==3)||args[1]!=='--archive'||!isAbsolute(args[2]!))))
    throw Error(usage);
  if(process.platform!=='linux'||process.arch!=='x64'||process.getuid?.()===0)throw Error('需要独立 Linux x64 非 root 测试机。');
  const scratch=await mkdtemp(join(tmpdir(),'rundo-qoder-init-'));
  try{
    const root=join(scratch,'root');
    await Promise.all(['opt/qoder/bundle','usr/lib','usr/lib64','etc','dev','proc','bin','home','config','work','tmp']
      .map(path=>mkdir(join(root,path),{mode:0o700,recursive:true})));
    await Promise.all([symlink('usr/lib',join(root,'lib')),symlink('usr/lib64',join(root,'lib64'))]);
    for(const path of ['bin/node','bin/setpriv','dev/null','dev/urandom','dev/random'])
      await writeFile(join(root,path),'',{mode:0o600});
    await writeFile(join(root,'config','settings.json'),JSON.stringify({
      general:{enableAutoUpdate:false},security:{disableYoloMode:true},
    }),{mode:0o600});
    await writeFile(join(root,'opt','qoder','probe.cjs'),preflight,{mode:0o600});
    await writeFile(join(root,'opt','qoder','work.cjs'),"process.chdir('/work');",{mode:0o600});
    const parent=await Promise.all(['net','mnt','pid','user'].map(async name=>
      (await stat('/proc/self/ns/'+name,{bigint:true})).ino.toString()));
    const node=await realpath(process.execPath);
    const command=(mode:string)=>['--user','--map-root-user','--mount','--net','--pid','--fork','--kill-child=SIGKILL',
      '--','/bin/sh',runner,root,node,parent[0]!,mode,...parent.slice(1)];
    try{await exec(unshare,command('preflight'),{env,cwd:scratch,timeout:6000,maxBuffer:4096});}
    catch{throw Error('文件系统或网络隔离预检未通过，未启动 Qoder。');}
    if(only){console.log(JSON.stringify({isolationVerified:true,initialized:false,sessionCreated:false}));return;}
    const archive=join(scratch,'pinned.tgz');
    await writeFile(archive,await sealedArchive(args[2]!),{mode:0o600,flag:'wx'});
    for(const member of ['package/bundle/qodercli.js','package/package.json']){
      const {stdout}=await exec('/usr/bin/tar',['-xOzf',archive,member],{encoding:'buffer',env,cwd:scratch,
        timeout:8000,maxBuffer:50*1024*1024});
      if(!stdout.length)throw Error('固定版本包缺少 ACP 入口。');
      await writeFile(join(root,'opt','qoder',member.slice(8)),stdout,{mode:0o600,flag:'wx'});
    }
    const child=spawn(unshare,command('initialize'),{cwd:scratch,env,stdio:['pipe','pipe','ignore']});
    let exited=false,stdoutObserved=false;
    const ended=new Promise<void>(resolve=>{
      const mark=()=>{exited=true;resolve();};
      child.once('exit',mark);child.once('error',mark);
    });
    // Detect only the presence of stdout, without retaining bytes or copying vendor text.
    child.stdout.once('data',()=>{stdoutObserved=true;});
    const rpc=new JsonLineRpc(child.stdout,child.stdin);
    const stop=()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');};
    child.once('error',()=>rpc.close());
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
    try{
      if(v2){
        // Match the runtime's v2 initialize request. Do not authenticate, open a
        // session, or follow an agent's suggestion to downgrade the protocol.
        const reply=await rpc.invoke('initialize',{
          protocolVersion:2,info:{name:'rundo',version:'0.1.0'},capabilities:{},
        });
        if(typeof reply!=='object'||reply===null||!('protocolVersion' in reply)||
          (reply.protocolVersion!==1&&reply.protocolVersion!==2))throw Error('无有效版本回执');
        console.log(JSON.stringify({version,isolationVerified:true,requestedProtocolVersion:2,
          reportedProtocolVersion:reply.protocolVersion,v2Negotiated:reply.protocolVersion===2,
          sessionCreated:false,modelCalled:false}));
        return;
      }
      const result=await inspectAcpV1(rpc);
      console.log(JSON.stringify({version,isolationVerified:true,initialized:true,protocolVersion:result.protocolVersion,
        declaredCapabilities:Object.values(result.declared).filter(Boolean).length,
        authenticationOffered:result.authenticationOffered,sessionCreated:false,modelCalled:false}));
    }catch(error){
      const outcome=classifyQoderInitializeFailure(error,{exited,stdoutObserved});
      throw Error('隔离已通过，但未收到有效的 Qoder ACP v'+(v2?'2':'1')+' 初始化回执（'+outcome+'）。未创建会话或调用模型。');
    }finally{
      process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
      stop();await ended;
    }
  }finally{await rm(scratch,{recursive:true,force:true});}
}
try{await main();}catch(error){console.error(error instanceof Error&&(
  error.message.startsWith('隔离')||error.message.startsWith('固定')||error.message.startsWith('请选择')||
  error.message.startsWith('文件系统')||error.message.startsWith('需要')||error.message.startsWith('用法'))?
  error.message:'Qoder 离线预检未通过。未输出日志或路径。');process.exitCode=1;}

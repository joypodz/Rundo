import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,readFile,realpath,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {inspectCodexHandshake} from '../packages/agent-drivers/src/codex/probe.ts';
import {JsonLineRpc} from '../packages/agent-drivers/src/transport/json-line-rpc.ts';

const version='0.174.0';
const archivedName='codex-app-server-x86_64-unknown-linux-musl';
const archiveBytes=89_571_340;
const archiveSha='1f8702461148f74f01727441902e15e7901ff105b14b271205bc01ccec341c19';
const usage='用法：node scripts/codex-sealed-handshake-proof.ts --isolated-runner (--preflight | --archive /绝对/固定包.tar.gz)';
const env={PATH:'/usr/sbin:/usr/bin:/bin',LANG:'C.UTF-8'};
const exec=promisify(execFile);
const runner=fileURLToPath(new URL('./codex-sealed-isolation.sh',import.meta.url));
const guard=String.raw`
const fs=require('node:fs'),assert=require('node:assert/strict');
const status=fs.readFileSync('/proc/self/status','utf8');
for(const field of ['CapEff','CapPrm','CapBnd','CapAmb','CapInh'])assert.match(status,new RegExp('^'+field+':\\s+0+$','m'));
assert.match(status,/^NoNewPrivs:\s+1$/m);
assert.notEqual(fs.statSync('/proc/self/ns/net',{bigint:true}).ino.toString(),process.argv[2]);
assert.ok(fs.readFileSync('/proc/net/dev','utf8').split('\n').slice(2).filter(Boolean).every(line=>line.trim().startsWith('lo:')));
assert.equal(fs.readFileSync('/proc/net/route','utf8').trim().split('\n').length,1);
for(const path of ['/workspace','/home/agent','/root','/etc/resolv.conf','/home/.codex','/config/auth.json','/config/config.toml','/work/.git','/proc/1/root/workspace','/proc/1/root/home/agent','/proc/1/root/etc/resolv.conf'])
  assert.equal(fs.existsSync(path),false);
for(const path of ['/home','/config','/work','/tmp'])assert.deepEqual(fs.readdirSync(path),[]);
assert.equal(process.env.HOME,'/home');assert.equal(process.env.CODEX_HOME,'/config');
assert.deepEqual(Object.keys(process.env).sort(),['HOME','LANG','PATH','CODEX_HOME','TMPDIR','XDG_CACHE_HOME','XDG_CONFIG_HOME'].sort());
`;

function decline(detail:string){return Error(detail);}
async function checkedBytes(path:string){
  if(!isAbsolute(path)||/[\x00-\x1f\x7f]/.test(path)||await realpath(path).catch(()=>undefined)!==path)
    throw decline('请选择规范路径下的官方固定版本包。');
  const source=await lstat(path);
  if(!source.isFile()||source.size!==archiveBytes)throw decline('官方固定包类型或大小不符。');
  // Work from the exact verified bytes, not a second read of the caller-controlled path.
  const bytes=await readFile(path);
  if(bytes.length!==archiveBytes||createHash('sha256').update(bytes).digest('hex')!==archiveSha)
    throw decline('官方固定包 SHA-256 不符。');
  return bytes;
}
async function copyBinary(archive:string,dest:string){
  const child=spawn('/usr/bin/tar',['-xOzf',archive,archivedName],{env,stdio:['ignore','pipe','ignore']});
  const ended=new Promise<boolean>(resolve=>{
    child.once('error',()=>resolve(false));child.once('exit',code=>resolve(code===0));
  });
  const timer=setTimeout(()=>child.kill('SIGKILL'),25_000);
  try{
    await pipeline(child.stdout,createWriteStream(dest,{flags:'wx',mode:0o500}));
    if(!await ended||!(await lstat(dest)).size)throw decline('固定包缺少 App Server 可执行文件。');
  }finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await ended;}
}
async function main(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){console.log(usage);return;}
  const preflight=args.length===2&&args[1]==='--preflight';
  if(args[0]!=='--isolated-runner'||(!preflight&&(args.length!==3||args[1]!=='--archive'||!isAbsolute(args[2]))))
    throw decline(usage);
  if(process.platform!=='linux'||process.arch!=='x64'||(process.getuid?.()??0)===0)
    throw decline('需要独立 Linux x64 非 root 测试机。');
  const scratch=await mkdtemp(join(tmpdir(),'rundo-codex-sealed-'));
  try{
    const root=join(scratch,'root');
    for(const entry of ['bin','dev','proc','usr/lib','usr/lib64','home','work','config','tmp','opt/codex','etc'])
      await mkdir(join(root,entry),{recursive:true,mode:0o700});
    await symlink('usr/lib',join(root,'lib'));await symlink('usr/lib64',join(root,'lib64'));
    for(const entry of ['bin/node','bin/sh','bin/setpriv','dev/null','dev/urandom','dev/random'])
      await writeFile(join(root,entry),'',{mode:0o600});
    await writeFile(join(root,'opt','codex','preflight.cjs'),guard,{mode:0o400});
    const parent=await Promise.all(['net','mnt','pid','user'].map(async name=>
      (await stat('/proc/self/ns/'+name,{bigint:true})).ino.toString()));
    const node=await realpath(process.execPath);
    const command=(mode:string)=>['--user','--map-root-user','--mount','--net','--pid','--fork','--kill-child=SIGKILL','--',
      '/bin/sh',runner,root,node,...parent,mode];
    try{await exec('/usr/bin/unshare',command('preflight'),{env,cwd:scratch,timeout:6000,maxBuffer:4096});}
    catch{throw decline('封闭环境预检未通过；没有启动 Codex。');}
    if(preflight){console.log(JSON.stringify({isolationVerified:true,agentStarted:false}));return;}
    const archive=join(scratch,'official.tar.gz');
    await writeFile(archive,await checkedBytes(args[2]!),{mode:0o400,flag:'wx'});
    await copyBinary(archive,join(root,'opt','codex','app-server'));
    const child=spawn('/usr/bin/unshare',command('initialize'),{env,cwd:scratch,stdio:['pipe','pipe','pipe']});
    let stderr='',unexpected=false;
    child.stderr.on('data',chunk=>{if(stderr.length<8192)stderr+=String(chunk).slice(0,8192-stderr.length);});
    const ended=new Promise<void>(resolve=>{
      child.once('exit',()=>resolve());child.once('error',()=>resolve());
    });
    const rpc=new JsonLineRpc(child.stdout,child.stdin,'codex-app-server',()=>{
      unexpected=true;throw decline('收到非预期的反向通知。'); // No unsolicited output, permissions or authentication traffic.
    });
    try{
      const result=await inspectCodexHandshake(rpc);
      if(!result.initialized||result.executionEnabled)throw decline('初始化结果不符合只读范围。');
      console.log(JSON.stringify({release:version,protocol:'codex-app-server',isolationVerified:true,initialized:true,
        authenticationAttempted:false,sessionCreated:false,modelCalled:false,executionEnabled:false}));
    }catch{
      rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await ended;
      const reason=unexpected?'unsolicited-notification':
        /unexpected argument|unrecognized option|Usage:/.test(stderr)?'arguments':
        /Permission denied|Operation not permitted/.test(stderr)?'permission':
        /No such file or directory|not found/.test(stderr)?'missing-runtime':
        /failed to|panicked|error:/i.test(stderr)?'startup-error':'no-initialize-response';
      throw decline('封闭环境中的 Codex 初始化未确认：'+reason+'。');
    }finally{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await ended;}
  }finally{await rm(scratch,{recursive:true,force:true});}
}
try{await main();}catch(error){
  console.error(error instanceof Error&&!('path' in error)?error.message:'隔离握手未完成。');
  process.exitCode=1;
}

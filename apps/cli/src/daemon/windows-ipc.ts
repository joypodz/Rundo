import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {win32} from 'node:path';
import {windowsIpcScript} from './windows-ipc-script.ts';
import {readDaemonResponse,replyToDaemonFrame,requestFrame,unavailableDaemon,validToken,type DaemonBinding} from './ipc-frame.ts';
import type {LocalTaskOperation} from './runtime-bridge.ts';

type BrokerMode='init'|'token'|'serve'|'exchange';
const fail=()=>Error('Windows Named Pipe 不可用：需要 Windows PowerShell 5.1 和当前用户独占的 Daemon 目录');
const b64=(value:string)=>Buffer.from(value,'utf8').toString('base64');
export function windowsDaemonDirectory(input:string){
  if(!/^[a-z]:\\[^\\]/i.test(input)||/[\x00-\x1f\x7f<>"|?*:/]/.test(input.slice(2))||
    Buffer.byteLength(input)>4096||input!==win32.normalize(input)||
    input.split('\\').some(part=>/[ .]$/.test(part)||/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part)))
    throw fail();
  return input;
}
type Broker=Readonly<{send(line:string):void;next(timeout?:number):Promise<string>;closed:Promise<number|null>;close():Promise<void>}>;
type OpenBroker=(mode:BrokerMode,directory:string)=>Broker;
const openBroker:OpenBroker=(mode,directory)=>{
  if(process.platform!=='win32')throw fail();
  const system=windowsDaemonDirectory(process.env.SystemRoot??'');
  const command=win32.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(command,['-NoProfile','-NonInteractive','-NoLogo','-EncodedCommand',Buffer.from(windowsIpcScript,'utf16le').toString('base64')],
    {shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const broker=brokerProcess(child);
  broker.send(mode);
  broker.send(b64(windowsDaemonDirectory(directory)));
  if(mode==='serve')broker.send(String(process.pid));
  return broker;
};

function brokerProcess(child:ChildProcessWithoutNullStreams):Broker{
  let exited=false,buffer='',pending:string|undefined;
  let reader:((line?:string)=>void)|undefined;
  const closed=new Promise<number|null>(resolve=>child.once('close',code=>{
    exited=true;reader?.();resolve(code);
  }));
  const close=async()=>{if(!exited)child.kill();await closed;};
  child.on('error',()=>{reader?.();});
  child.stdin.on('error',()=>{void close();});
  child.stderr.resume(); // Never surface native paths, input or credentials in error output.
  child.stdout.setEncoding('ascii');
  child.stdout.on('data',(data:string)=>{
    buffer+=data;
    if(buffer.length>44_100){void close();return;}
    const end=buffer.indexOf('\n');
    if(end<0)return;
    if(end!==buffer.length-1||pending!==undefined){void close();return;}
    const line=buffer.slice(0,end).replace(/\r$/,'');buffer='';
    if(reader)reader(line);else pending=line;
  });
  return {
    send(line){if(exited||!/^[\x20-\x7e]{1,44_000}$/.test(line))throw fail();child.stdin.write(line+'\n');},
    next(timeout){
      if(pending!==undefined){const line=pending;pending=undefined;return Promise.resolve(line);}
      if(exited||reader)throw fail();
      return new Promise((resolve,reject)=>{
        const timer=timeout===undefined?undefined:setTimeout(()=>{reader?.();void close();},timeout);
        reader=(line)=>{
          reader=undefined;clearTimeout(timer);
          if(line===undefined)reject(fail());else resolve(line);
        };
      });
    },
    closed,close,
  };
}
function brokerBytes(line:string,max:number){
  if(!/^[a-zA-Z0-9+/]+={0,2}$/.test(line)||line.length>Math.ceil(max/3)*4)throw fail();
  const bytes=Buffer.from(line,'base64');
  if(bytes.length>max||bytes.toString('base64')!==line)throw fail();
  return bytes;
}

export function windowsDaemonIpc(open:OpenBroker=openBroker){
  async function once(mode:Exclude<BrokerMode,'serve'>,directory:string,payload?:string){
    const broker=open(mode,windowsDaemonDirectory(directory));
    try{
      if(payload!==undefined)broker.send(b64(payload));
      const line=await broker.next(12_000);
      // A successful single-operation helper must exit too; do not accept partial success.
      const timeout=AbortSignal.timeout(3000);
      const code=await Promise.race([broker.closed,new Promise<never>((_,reject)=>timeout.addEventListener('abort',()=>reject(fail()),{once:true}))]);
      if(code!==0)throw fail();
      return line;
    }finally{await broker.close();}
  }
  async function exchange(binding:DaemonBinding,id?:string,operation:LocalTaskOperation='status',text?:string){
    if(!validToken(binding.token))throw unavailableDaemon();
    const raw=await once('exchange',binding.directory,requestFrame(binding,id,operation,text));
    return readDaemonResponse(brokerBytes(raw,1024),'windows-pipe',id,operation);
  }
  return {
    async prepare(directory:string){
      const value=await once('init',directory);
      if(value!=='created'&&value!=='existing')throw fail();
      return {created:value==='created'};
    },
    async token(directory:string){
      const value=await once('token',directory);
      if(!validToken(value))throw fail();
      return value;
    },
    async listen(binding:DaemonBinding){
      if(!validToken(binding.token))throw fail();
      const broker=open('serve',windowsDaemonDirectory(binding.directory));
      const expected=Buffer.from(binding.token,'ascii');
      try{
        if(await broker.next(12_000)!=='ready')throw fail();
      }catch(error){expected.fill(0);await broker.close();throw error;}
      const done=(async()=>{
        try{
          while(true){
            const request=brokerBytes(await broker.next(),32_768);
            const reply=await replyToDaemonFrame(request,expected,binding,'windows-pipe');
            broker.send(b64(reply));
          }
        }finally{
          expected.fill(0);
          await broker.close();
        }
      })();
      void done.catch(()=>{});
      return {close:broker.close,done};
    },
    async probe(binding:DaemonBinding){await exchange(binding);},
    async lookup(binding:DaemonBinding,id:string,operation?:LocalTaskOperation,text?:string){
      const task=await exchange(binding,id,operation,text);
      if(!task)throw unavailableDaemon();
      return task;
    },
  };
}

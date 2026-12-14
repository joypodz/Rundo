import {discoverTrust} from './local-trust.mjs';
import {connect} from 'node:net';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {lstat,realpath} from 'node:fs/promises';
import {z} from 'zod';

const ack=z.strictObject({ok:z.literal(true)});
export const targetId=z.string().regex(/^[a-f0-9]{32}$/);
const feed=ack.extend({items:z.array(z.strictObject({
  ref:z.string().regex(/^[a-f0-9]{8}$/),
  target:targetId.optional(),
  state:z.enum(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']),
  stopping:z.boolean(),attention:z.enum(['task','read','followup']).nullable()
})).max(40),chat:z.literal(true).optional()});
const refused={ok:false};
const unavailable=()=>new Error('Pair again');
export const viewId=z.string().regex(/^[a-f0-9]{32}$/);
export const pairCode=z.string().regex(/^[1-9]\d{3}[1-9]\d{7}$/);
export const draftText=z.string().min(1).max(12000).refine(
  s=>Boolean(s.trim())&&Buffer.byteLength(s)<=12000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)
);

export async function privateDirectory(){
  const root=join(homedir(),'.rundo-desktop');
  const s=await lstat(root);
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||await realpath(root)!==root)throw unavailable();
  return root;
}

function dialogue(socket,onEnd){
  let pending,frame='';
  socket.setEncoding('utf8');
  socket.on('error',()=>socket.destroy());
  socket.on('close',()=>{pending?.reject(unavailable());onEnd()});
  socket.on('data',part=>{
    frame+=part;
    if(!pending||frame.length>16384){socket.destroy();return;}
    if(!frame.includes('\n'))return;
    if(frame.indexOf('\n')!==frame.length-1){socket.destroy();return;}
    try{
      const value=JSON.parse(frame);
      frame='';pending.resolve(value);pending=undefined;
    }catch{socket.destroy();}
  });
  return {
    socket,
    request(line){
      if(socket.destroyed||pending)return Promise.reject(unavailable());
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>socket.destroy(),3000);
        pending={
          resolve:v=>{clearTimeout(timer);resolve(v)},
          reject:err=>{clearTimeout(timer);reject(err)}
        };
        socket.write(line+'\n');
      });
    },
  };
}

// A fresh page cannot silently reuse another page's pairing, even on a shared MCP transport.
export function connection(){
  let current;
  function close(session=current){
    if(session===current)current=undefined;
    session?.wire?.socket.destroy();
  }
  async function pair({view,code}){
    if(current||!viewId.safeParse(view).success||!pairCode.safeParse(code).success)return refused;
    const session={view,busy:true};
    current=session;
    try{
      const address=join(await privateDirectory(),'view-'+code.slice(0,4)+'.sock');
      const s=await lstat(address);
      if(current!==session||!s.isSocket()||s.uid!==process.getuid?.()||Buffer.byteLength(address)>100)throw unavailable();
      session.wire=dialogue(connect(address),()=>close(session));
      ack.parse(await session.wire.request(code.slice(4)));
      // Older terminals reject extra keys. Keep their read-only feed without inventing a target from a display ref.
      session.status='{"type":"status","targets":true,"chat":true}';
      let reply=await session.wire.request(session.status);
      if(reply?.ok===false){
        session.status='{"type":"status","targets":true}';
        reply=await session.wire.request(session.status);
      }
      if(reply?.ok===false){
        session.status='{"type":"status"}';
        reply=await session.wire.request(session.status);
      }
      const data=feed.parse(reply);
      if(current!==session)return refused;
      session.chat=data.chat===true;session.busy=false;
      return data;
    }catch{close(session);return refused;}
  }
  async function act(view,type,draft,target){
    const session=current;
    if(!session||session.view!==view)return refused;
    if(type==='disconnect'){close(session);return {ok:true};}
    if(!session.wire||session.busy)return {ok:false,busy:true};
    if(type!=='open'&&type!=='status')return refused;
    if(draft!==undefined&&(type!=='open'||!draftText.safeParse(draft).success))return refused;
    if(target!==undefined&&(type!=='open'||draft!==undefined||!targetId.safeParse(target).success))return refused;
    session.busy=true;
    try{
      const data=await session.wire.request(type==='status'?session.status:JSON.stringify({type,draft,target}));
      if(current!==session)return refused;
      if(target&&data?.ok===false&&data.expired===true)return {ok:false,expired:true};
      if(data?.ok===false)return {ok:false,busy:true};
      return (type==='status'?feed:ack).parse(data);
    }catch{close(session);return refused;}
    finally{session.busy=false;}
  }
  async function chat(view,type,data){
    const session=current;
    if(!session||session.view!==view||!session.chat)return refused;
    if(!session.wire||session.busy)return {ok:false,busy:true};
    session.busy=true;
    try{
      const result=await session.wire.request(JSON.stringify({type,...data}));
      return current===session&&typeof result?.ok==='boolean'?result:refused;
    }catch{close(session);return refused;}
    finally{session.busy=false;}
  }
  async function auto(view){
    if(current||!viewId.safeParse(view).success)return {ok:false,state:'busy'};
    const probe={view,busy:true};current=probe;
    let result;
    try{result=await discoverTrust(privateDirectory);}catch{result={state:'offline'};}
    if(current!==probe)return refused;
    current=undefined;
    if(result.state==='ready'&&pairCode.safeParse(result.code).success)
      return pair({view,code:result.code});
    if(result.state==='pending'&&/^[a-f0-9]{12}$/.test(result.fingerprint))
      return {ok:false,state:'pending',fingerprint:result.fingerprint};
    return {ok:false,state:['offline','blocked','busy','multiple'].includes(result.state)?result.state:'offline'};
  }
  return {pair,auto,act,chat,close:()=>close()};
}

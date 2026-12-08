import {request} from 'node:http';

const phases=['queued','submitting','running','cancel_requested','succeeded','failed','cancelled'] as const;
type Phase=typeof phases[number];
export type LocalTaskOperation='status'|'cancel'|'submit';
export type LocalTaskStatus=Readonly<{id:string;state:Phase;cancellationRequested:boolean}>;
export const localTaskId=(value:unknown):value is string=>typeof value==='string'&&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export const localTaskPrompt=(value:unknown):value is string=>typeof value==='string'&&Boolean(value.trim())&&
  Buffer.byteLength(value)<=12_000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);

export function readLocalTaskStatus(value:unknown,id?:string):LocalTaskStatus|undefined{
  if(!value||typeof value!=='object'||!('id' in value)||!localTaskId(value.id)||(id!==undefined&&value.id!==id)||
    !('state' in value)||!phases.includes(value.state as Phase)||
    !('cancellationRequested' in value)||typeof value.cancellationRequested!=='boolean')return;
  return Object.freeze({id:value.id,state:value.state as Phase,cancellationRequested:value.cancellationRequested});
}

/** A fixed local task bridge; clients cannot supply arbitrary hosts, methods, or paths. */
export function daemonRuntimeStatus(port:string|undefined,token:string){
  if(port===undefined)return undefined;
  if(!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535)throw Error('本机运行端端口无效');
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('本机运行端令牌无效');
  return async(id:string,operation:LocalTaskOperation='status',text?:string):Promise<LocalTaskStatus|undefined>=>{
    if(!localTaskId(id)||!(['status','cancel','submit'] as const).includes(operation)||
      (operation==='submit'?!localTaskPrompt(text):text!==undefined))return undefined;
    return new Promise(resolve=>{
      let timer:ReturnType<typeof setTimeout>|undefined;
      const done=(status?:LocalTaskStatus)=>{
        clearTimeout(timer);
        resolve(status);
      };
      // Direct IPv4 loopback transport ignores HTTP proxy settings and never follows redirects.
      const cancel=operation==='cancel',submit=operation==='submit';
      const path=submit?'/v1/runtime/tasks':'/v1/runtime/tasks/'+id+(cancel?'/cancel':'');
      const body=submit?JSON.stringify({messageId:id,text}):undefined;
      const headers={authorization:'Bearer rundo-owner-'+token,...(body===undefined?{}:{
        'content-type':'application/json','content-length':String(Buffer.byteLength(body)),
      })};
      const call=request({host:'127.0.0.1',port:Number(port),agent:false,path,
        method:cancel||submit?'POST':'GET',headers},response=>{
        if(response.statusCode!==200&&(!submit||response.statusCode!==201)){response.destroy();done();return;}
        let size=0;const chunks:Buffer[]=[];
        response.on('error',()=>done());
        response.on('data',(chunk:Buffer)=>{
          size+=chunk.length;
          if(size>4096){response.destroy();done();return;}
          chunks.push(chunk);
        });
        response.on('end',()=>{
          try{
            const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
            done(readLocalTaskStatus(body?.task,submit?undefined:id));
          }catch{done();}
        });
      });
      timer=setTimeout(()=>{call.destroy();done();},1000);
      call.on('error',()=>done());
      call.end(body);
    });
  };
}

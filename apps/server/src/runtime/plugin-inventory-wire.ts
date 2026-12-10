import type {Readable} from 'node:stream';
import {z} from 'zod';
import {isPluginName} from '@rundo/sdk';
import {invalidPlugin} from '@rundo/sdk';

// 32 modules × 32 registrations with two 48-character names each fit this limit.
export const inventoryBytes=256*1024,requestBytes=32*1024;
const header={v:z.literal(1),nonce:z.uuid()};
export const inspection=z.strictObject({...header,directory:z.string().min(1).max(4096)});
const name=z.string().max(48).refine(isPluginName);
const registration=z.strictObject({pluginId:name,kind:z.enum(['driver','channel','sandbox','auth']),name,
  id:z.string().min(3).max(97)}).refine(r=>r.id===r.pluginId+':'+r.name);
export const inventoryReply=z.strictObject({...header,registrations:z.array(registration).max(32*32)}).refine(({registrations})=>{
  const seen=new Set<string>(),perPlugin=new Map<string,number>();
  for(const {kind,id,pluginId} of registrations){
    const key=kind+'/'+id,count=(perPlugin.get(pluginId)??0)+1;
    if(seen.has(key)||count>32)return false;
    seen.add(key);perPlugin.set(pluginId,count);
  }
  return perPlugin.size<=32;
});

/** One EOF-terminated document. Enforce the byte limit before decoding or parsing any JSON. */
export async function readInventoryPacket(stream:Readable,limit:number):Promise<unknown>{
  const chunks:Buffer[]=[];let length=0;
  for await(const part of stream){
    if(!Buffer.isBuffer(part)||(length+=part.length)>limit)throw invalidPlugin();
    chunks.push(part);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)));
}

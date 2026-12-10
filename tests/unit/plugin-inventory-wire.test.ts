import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {expect,it} from 'vitest';
import {inventoryReply,readInventoryPacket} from '../../apps/server/src/runtime/plugin-inventory-wire.ts';

it('accepts only scoped, consistent, unique metadata and refuses arbitrary provider fields',()=>{
  const head={v:1,nonce:randomUUID()},r={kind:'driver',pluginId:'one',name:'task',id:'one:task'};
  const valid=(...registrations:unknown[])=>inventoryReply.safeParse({...head,registrations}).success;
  expect(valid(r,{...r,kind:'auth'})).toBe(true);expect(valid(r,r)).toBe(false);
  for(const row of [{...r,id:'other:task'},{...r,kind:'tokens'},{...r,handler:'private'},null])
    expect(valid(row)).toBe(false);
  const many=Array.from({length:33},(_,i)=>({...r,name:'n'+i,id:'one:n'+i}));
  expect(valid(...many)).toBe(false);expect(valid(...many.map((row,i)=>({...row,pluginId:'p'+i,id:'p'+i+':'+row.name})))).toBe(false);
});

it('reads one bounded, complete UTF-8 document without parsing over-limit or trailing bytes',async()=>{
  const read=(text:Buffer[],limit:number)=>readInventoryPacket(Readable.from(text),limit);
  const data=Buffer.from('{"name":"现"}');
  await expect(read([data.subarray(0,10),data.subarray(10)],data.length)).resolves.toEqual({name:'现'});
  await expect(read([data],data.length-1)).rejects.toThrow();
  await expect(read([data,data],2048)).rejects.toThrow();
  await expect(read([Buffer.from([34,255,34])],2048)).rejects.toThrow();
});

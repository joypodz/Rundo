import {createWriteStream} from 'node:fs';
import {loadRundoPlugins} from '@rundo/sdk/node';
import {inspection,inventoryBytes,inventoryReply,readInventoryPacket,requestBytes} from './plugin-inventory-wire.ts';

// No general-purpose Node message channel is exposed to module code. Only the
// bounded, dedicated metadata pipe remains; stdout and stderr go nowhere.
if(!process.connected||!process.disconnect)process.exit(1);
try{
  await new Promise<void>(resolve=>{process.once('disconnect',resolve);process.disconnect!();});
  const {nonce,directory}=inspection.parse(await readInventoryPacket(process.stdin,requestBytes));
  const registry=await loadRundoPlugins({RUNDO_PLUGINS_DIR:directory});
  const body=JSON.stringify(inventoryReply.parse({v:1,nonce,registrations:registry.list()}));
  if(Buffer.byteLength(body)>inventoryBytes)process.exit(1);
  const output=createWriteStream('',{fd:3});
  await new Promise<void>((resolve,reject)=>{output.once('error',reject);output.once('close',resolve);output.end(body);});
  // A timer opened during setup must not keep a one-shot inventory process alive.
  process.exit(0);
}catch{process.exit(1);}

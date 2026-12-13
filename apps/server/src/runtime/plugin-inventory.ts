import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {invalidPlugin,type PluginRegistration,type RundoPluginRegistry} from '@rundo/sdk';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';
import {inspection,inventoryBytes,inventoryReply,readInventoryPacket} from './plugin-inventory-wire.ts';

function metadata(rows:readonly PluginRegistration[]):RundoPluginRegistry{
  const visible=Object.freeze(rows.map(row=>Object.freeze(row)));
  // This host view has no provider references, even for an explicitly trusted installation.
  return Object.freeze({list:()=>visible,get:()=>undefined});
}

/** Ordinary discovery runs setup in a short-lived child. Same-UID code is not OS-sandboxed. */
export async function inspectPluginInventory(env:Readonly<Record<string,string|undefined>>=process.env){
  const {pluginsDir:directory}=parseRuntimeEnvironment({RUNDO_PLUGINS_DIR:env.RUNDO_PLUGINS_DIR});
  if(directory===undefined)return metadata([]);
  const childEntry=import.meta.url.endsWith('.mjs')?'./plugin-inventory-child.mjs':'./plugin-inventory-child.ts';
  const nonce=randomUUID(),input=JSON.stringify(inspection.parse({v:1,nonce,directory}));
  const cwd=await mkdtemp(join(await realpath(tmpdir()),'rundo-inventory-'));
  try{
    const child=fork(new URL(childEntry,import.meta.url),[],{cwd,env:{},
      execArgv:['--max-old-space-size=128'],stdio:['pipe','ignore','ignore','pipe','ipc']});
    const exited=Promise.withResolvers<boolean>(),deadline=Promise.withResolvers<never>();
    child.once('error',()=>exited.resolve(false));
    child.once('exit',(code,signal)=>exited.resolve(code===0&&!signal));
    // Short-lived inventory has no external calls or provider start to replay.
    const timer=setTimeout(()=>deadline.reject(invalidPlugin()),5_000);
    const out=child.stdio[3];
    try{
      if(!(out instanceof Readable)||!child.stdin)throw invalidPlugin();
      child.stdin.on('error',()=>deadline.reject(invalidPlugin()));
      child.stdin.end(input);
      const [raw,ok]=await Promise.race([deadline.promise,Promise.all([readInventoryPacket(out,inventoryBytes),exited.promise])]);
      if(!ok)throw invalidPlugin();
      const result=inventoryReply.parse(raw);
      if(result.nonce!==nonce)throw invalidPlugin();
      return metadata(result.registrations);
    }finally{
      clearTimeout(timer);child.stdin?.destroy();if(out instanceof Readable)out.destroy();
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      await exited.promise;
    }
  }catch{throw invalidPlugin();}
  finally{await rm(cwd,{recursive:true,force:true});}
}

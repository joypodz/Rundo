import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {loadRundoPlugins} from '@rundo/sdk/node';
import {readLocalToken} from '@rundo/protocol/local-token';
import {createRuntimeApp} from './runtime-app.ts';
import {openPrivateRuntimeDb} from './runtime-local.ts';
import {listenRuntimeLoopback} from './runtime-loopback.ts';

const identifier=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const config=z.strictObject({
  directory:z.string().max(4096).refine(path=>isAbsolute(path)&&!/[\x00-\x1f\x7f]/.test(path)),
  tenant:identifier,owner:identifier,port:z.number().int().min(0).max(65535),
  driver:z.string().regex(/^[a-z][a-z0-9-]{0,47}:[a-z][a-z0-9-]{0,47}$/),
  entrySha256:z.string().regex(/^[0-9a-f]{64}$/),
  deploymentRevision:identifier,
});

/** One administrator-selected hosted driver; does not replace the built-in ACP entry. */
export async function startHostedPluginRuntime(input:unknown){
  const selected=config.parse(input);
  const owner=Object.freeze({tenant:selected.tenant,actor:selected.owner});
  const ownerToken=await readLocalToken(selected.directory);
  const [pluginId]=selected.driver.split(':');
  const plugins=await loadRundoPlugins(process.env,{pluginId,sha256:selected.entrySha256});
  const hostedPlugin=plugins.get('driver',selected.driver);
  if(!hostedPlugin||hostedPlugin.capabilities.execution!=='hosted')throw Error('未配置可信的托管驱动');
  // Changing entry bytes or the deployment revision can never run tasks approved for an older revision.
  const identity=createHash('sha256').update(JSON.stringify(
    [selected.driver,selected.entrySha256,selected.deploymentRevision])).digest('hex');
  const driverId='plugin-'+identity.slice(0,56);
  const db=await openPrivateRuntimeDb(selected.directory);
  try{
    const runtime=createRuntimeApp({db,owner,ownerToken,driverId,plugins,hostedPlugin:{name:selected.driver,driver:hostedPlugin}});
    const listener=await listenRuntimeLoopback(runtime,selected.port);
    let closing:Promise<void>|undefined;
    return Object.freeze({url:listener.url,close:()=>closing??=listener.close().finally(()=>db.close())});
  }catch(error){db.close();throw error;}
}

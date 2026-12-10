import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {registerRundoPlugins,type RundoPluginContext} from '@rundo/sdk';
import {startHostedDriverBroker} from './hosted-driver-broker.ts';
import {readLocalToken} from '@rundo/protocol/local-token';

const identifier=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const config=z.strictObject({
  directory:z.string().max(4096).refine(path=>isAbsolute(path)&&!/[\x00-\x1f\x7f]/.test(path)),
  tenant:identifier,owner:identifier,port:z.number().int().min(0).max(65535),
  driver:z.string().regex(/^[a-z][a-z0-9-]{0,47}:[a-z][a-z0-9-]{0,47}$/),
  entrySha256:z.string().regex(/^[0-9a-f]{64}$/),
  deploymentRevision:identifier,
});

/** One administrator-selected hosted driver; does not replace the built-in ACP entry. */
export async function enrollHostedPluginRuntime(input:unknown,env:NodeJS.ProcessEnv=process.env){
  const selected=config.parse(input);
  const owner=Object.freeze({tenant:selected.tenant,actor:selected.owner});
  const ownerToken=await readLocalToken(selected.directory);
  const [pluginId,name]=selected.driver.split(':');
  const directory=env.RUNDO_PLUGINS_DIR;
  if(!pluginId||!name||!directory)throw Error('未配置可信的托管驱动');
  const broker=await startHostedDriverBroker({op:'init',directory,driver:selected.driver,sha256:selected.entrySha256});
  // Only this internal proxy is registered in the host: importing or inspecting the
  // administrator's actual module here would execute its top-level code before approval.
  const plugins=await registerRundoPlugins([{id:pluginId,plugin:{id:pluginId,apiVersion:1,
    setup(ctx:RundoPluginContext){ctx.registerDriver(name,broker.driver);}}}])
    .catch(async error=>{await broker.close();throw error;});
  // Changing entry bytes or the deployment revision can never run tasks approved for an older revision.
  const identity=createHash('sha256').update(JSON.stringify(
    [selected.driver,selected.entrySha256,selected.deploymentRevision])).digest('hex');
  const driverId='plugin-'+identity.slice(0,56);
  return Object.freeze({directory:selected.directory,port:selected.port,owner,ownerToken,driverId,plugins,
    closeBroker:broker.close,hostedPlugin:Object.freeze({name:selected.driver,driver:broker.driver,acceptsNewRun:broker.acceptsNewRun})});
}

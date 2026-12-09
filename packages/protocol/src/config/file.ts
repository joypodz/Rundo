import {constants} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join,parse} from 'node:path';
import {parseRuntimeEnvironment} from './environment.ts';

export const runtimeConfigKeys=['RUNDO_PORT','RUNDO_DB_URL','RUNDO_REDIS_URL','RUNDO_PLUGINS_DIR'] as const;
export type RuntimeConfigKey=typeof runtimeConfigKeys[number];
export type RuntimeConfig=Partial<Record<RuntimeConfigKey,string>>;
const names=new Set<string>(runtimeConfigKeys);
const limit=12_288;
const invalid=()=>Error('本机配置无效或不可安全访问');
const missing=(e:unknown)=>e instanceof Error&&'code' in e&&e.code==='ENOENT';
export const isRuntimeConfigKey=(key:unknown):key is RuntimeConfigKey=>typeof key==='string'&&names.has(key);

export function decodeRuntimeConfig(raw:unknown):RuntimeConfig {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw invalid();
  const config:RuntimeConfig={};
  for(const [key,value] of Object.entries(raw)){
    if(!isRuntimeConfigKey(key)||typeof value!=='string')throw invalid();
    config[key]=value;
  }
  parseRuntimeEnvironment(config);
  return config;
}

function configDirectory(env:NodeJS.ProcessEnv){
  const location=env.RUNDO_HOME??env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo');
  if(env.RUNDO_HOME!==undefined&&env.RUNDO_DAEMON_DIR!==undefined&&env.RUNDO_HOME!==env.RUNDO_DAEMON_DIR)
    throw Error('运行配置冲突：RUNDO_HOME 与 RUNDO_DAEMON_DIR');
  if(!isAbsolute(location)||location===parse(location).root||/[\x00-\x1f\x7f]/.test(location))throw invalid();
  return location;
}

async function privatePath(path:string){
  const owner=process.getuid?.();
  if(owner===undefined||!isAbsolute(path)||path===parse(path).root||await realpath(path)!==path)throw invalid();
  const local=await lstat(path);
  if(!local.isDirectory()||local.uid!==owner||(local.mode&0o077)!==0)throw invalid();
  await trustedParents(path,owner);
  return owner;
}

async function trustedParents(path:string,owner:number) {
  for(let parent=dirname(path);;parent=dirname(parent)){
    const check=await lstat(parent);
    if(!check.isDirectory()||(check.uid!==0&&check.uid!==owner)||
      ((check.mode&0o022)!==0&&!(check.uid===0&&(check.mode&0o1000)!==0)))throw invalid();
    if(parent===dirname(parent))break;
  }
}

async function readPrivateFile(path:string,owner:number){
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const meta=await handle.stat();
    if(!meta.isFile()||meta.nlink!==1||meta.uid!==owner||(meta.mode&0o077)!==0||meta.size>limit)throw invalid();
    const bytes=Buffer.alloc(limit+1);
    try {
      let used=0;
      while(used<bytes.length){
        const {bytesRead}=await handle.read(bytes,used,bytes.length-used,null);
        if(bytesRead===0)break;
        used+=bytesRead;
      }
      if(used>limit)throw invalid();
      return new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used));
    }finally{bytes.fill(0);}
  }finally{await handle.close();}
}

export function parseRuntimeConfig(text:string){
  if(Buffer.byteLength(text)>limit)throw invalid();
  let raw:unknown;
  try{raw=JSON.parse(text);}catch{throw invalid();}
  return decodeRuntimeConfig(raw);
}

export async function importRuntimeConfig(path:string){
  try{
    if(!isAbsolute(path)||await realpath(path)!==path)throw invalid();
    return parseRuntimeConfig(await readPrivateFile(path,await privatePath(dirname(path))));
  }catch{throw invalid();}
}

async function readConfig(directory:string):Promise<RuntimeConfig>{
  if(process.getuid===undefined)return {}; // No portable ownership check on Windows yet.
  const path=join(directory,'config.json');
  try{await lstat(path);}catch(error){if(missing(error))return {};throw invalid();}
  try{return parseRuntimeConfig(await readPrivateFile(path,await privatePath(directory)));}
  catch{throw invalid();}
}

/** Merge only supported deployment fields, never executing a dotenv file or reading project-relative paths. */
export function mergeRuntimeConfig(config:RuntimeConfig,env:NodeJS.ProcessEnv):NodeJS.ProcessEnv{
  const file={...config};
  if(env.REDIS_URL!==undefined)delete file.RUNDO_REDIS_URL;
  const effective:NodeJS.ProcessEnv={...file,...Object.fromEntries(Object.entries(env).filter(([,value])=>value!==undefined))};
  parseRuntimeEnvironment(effective);
  return effective;
}

export async function loadLocalRuntimeConfig(env:NodeJS.ProcessEnv=process.env){
  parseRuntimeEnvironment(env);
  const file=await readConfig(configDirectory(env));
  return {file,env:mergeRuntimeConfig(file,env)};
}

export async function updateLocalRuntimeConfig(env:NodeJS.ProcessEnv,change:(previous:RuntimeConfig)=>RuntimeConfig){
  if(process.getuid===undefined)throw invalid();
  parseRuntimeEnvironment(env);
  const directory=configDirectory(env);
  if(!isAbsolute(directory)||directory===parse(directory).root||await realpath(dirname(directory)).catch(()=>undefined)!==dirname(directory))throw invalid();
  await trustedParents(directory,process.getuid());
  try{await mkdir(directory,{mode:0o700});}catch(error){if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw invalid();}
  await privatePath(directory);
  const lock=join(directory,'.config-write');
  try{await mkdir(lock,{mode:0o700});}catch{throw Error('配置正在写入；请稍后重试');}
  let stage:string|undefined;
  try{
    const validated=decodeRuntimeConfig(change(await readConfig(directory)));
    stage=await mkdtemp(join(lock,'write-'));
    const path=join(stage,'config.json');
    await writeFile(path,JSON.stringify(validated,null,2)+'\n',{mode:0o600,flag:'wx'});
    // A reader sees a complete old or new file; a second writer cannot lose a concurrent update.
    await rename(path,join(directory,'config.json'));
  }catch{throw invalid();}
  finally{
    if(stage)await rm(stage,{recursive:true,force:true});
    await rm(lock,{recursive:true,force:true});
  }
}

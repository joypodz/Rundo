import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,delimiter,dirname,join,sep} from 'node:path';
import {trustedAdapterAncestors} from './codex-adapter-install.ts';
import {findInstalledCodexAdapter} from './try-codex.ts';

const suffix=sep+join('node_modules','@agentclientprotocol','codex-acp');
const codexSuffix=sep+join('node_modules','@openai','codex');

/** Resolve the official npm launcher beside a verified ACP installation, without
 * searching the workspace, reading credentials or fetching another version. */
export async function findBundledCodex(adapter:string){
  let root=dirname(adapter);
  while(root!==dirname(root)&&!root.endsWith(suffix))root=dirname(root);
  if(!root.endsWith(suffix))return;
  const modulesDir=dirname(dirname(root));
  const store=dirname(dirname(modulesDir));
  for(const modules of [join(root,'node_modules'),modulesDir]){
    try{
      const candidate=join(modules,'@openai','codex'),bundled=await realpath(candidate);
      // With pnpm's isolated layout the dependency is a link to a peer package
      // in the same virtual store. Do not follow external or arbitrary redirects.
      if(bundled!==candidate&&(basename(store)!=='.pnpm'||!bundled.startsWith(store+sep)||!bundled.endsWith(codexSuffix)))continue;
      if(!await trustedAdapterAncestors(bundled))continue;
      const manifest=join(bundled,'package.json'),stat=await lstat(manifest);
      if(!stat.isFile()||(stat.mode&0o022)!==0||stat.size>32_768)continue;
      const entry=join(bundled,'bin','codex.js'),bin=await lstat(entry);
      const names=JSON.parse(await readFile(manifest,'utf8')) as {name?:unknown;bin?:{codex?:unknown}};
      if(names.name==='@openai/codex'&&(names.bin?.codex==='bin/codex.js'||names.bin?.codex==='./bin/codex.js')&&
        bin.isFile()&&(bin.mode&0o022)===0&&await realpath(entry)===entry&&await trustedAdapterAncestors(dirname(entry)))return entry;
    }catch{/* A damaged or redirected package is not a trusted login executable. */}
  }
}

export async function loginBundledCodex(statusOnly:boolean){
  if(!statusOnly&&(!process.stdin.isTTY||!process.stdout.isTTY))
    throw Error('请在交互终端运行 pnpm dev --login，由你在浏览器完成登录。');
  const installed=await findInstalledCodexAdapter();
  const entry=installed&&await findBundledCodex(installed);
  if(!entry)throw Error('未找到适配器自带的 Codex。请先运行 pnpm install --frozen-lockfile，或使用已安装的 codex login。');
  const node=await realpath(process.execPath);
  const child=spawn(node,[entry,'login',...(statusOnly?['status']:[])],{shell:false,stdio:'inherit',
    env:{HOME:homedir(),PATH:[dirname(node),'/usr/bin','/bin'].join(delimiter),LANG:'C.UTF-8'}});
  const [code]=await once(child,'close');
  return typeof code==='number'?code:1;
}

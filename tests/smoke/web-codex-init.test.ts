import {lstat,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {initWebCodex} from '../../apps/cli/src/commands/web-codex-init.ts';
import {readConfig} from '../../apps/server/src/runtime/config-file.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';

it.skipIf(process.platform==='win32')('writes a private complete web config for an explicit adapter without running it or replacing config',async()=>{
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-web-codex-')));
  try{
    const home=join(base,'owner'),workspace=join(base,'workspace'),entry=join(base,'adapter.mjs'),link=join(base,'codex-acp');
    await mkdir(workspace);await writeFile(entry,'throw Error("initializer must not launch adapter");',{mode:0o600});
    await symlink(entry,link);
    await expect(initWebCodex(undefined,workspace,link)).rejects.toThrow('RUNDO_HOME');
    await expect(initWebCodex(home,workspace,link)).resolves.toEqual({ready:true,config:'server.json',agent:'codex',started:false});
    const file=join(home,'server.json'),before=await readFile(file);
    expect((await lstat(file)).mode&0o777).toBe(0o600);
    const enrolled=await enrollLocalRuntime(await readConfig(file));
    try{
      const binding=await enrolled.bind(enrolled.owner);
      expect(binding?.agent.args).toEqual([entry]);
      expect(binding?.grant.root).toBe(workspace);
    }finally{enrolled.close();}
    await expect(initWebCodex(home,workspace,entry)).rejects.toThrow('没有覆盖');
    expect(await readFile(file)).toEqual(before);
  }finally{await rm(base,{recursive:true,force:true});}
});

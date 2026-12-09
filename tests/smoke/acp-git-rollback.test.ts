import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {AcpLocalAgentDriver} from '../../packages/agent-drivers/src/node/index.ts';
import {gitRollbackAvailability,gitRollbackCommand} from '../../packages/agent-drivers/src/node/git-rollback.ts';

it.skipIf(process.platform==='win32').each(['rollback-clear','rollback-unknown','not-authorized','default-off'])(
  'takes and seals an opted-in snapshot only with approved and confirmed ACP completion (%s)',async mode=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-git-')));
    const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
    const file=join(root,'tracked.txt');
    const task='fixture-task';
    const executable=await realpath(process.execPath);
    const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
    const terminalReceipt=vi.fn();
    const approved=mode!=='not-authorized';
    const enabled=mode!=='default-off';
    let ready:(()=>boolean)|undefined;
    const driver=new AcpLocalAgentDriver({
      ...(enabled?{exclusiveWorkspaceReady:()=>ready?.()===true}:{}),
      resolve:async()=>({agent:{executable,args:[peer,mode==='rollback-unknown'?mode:'rollback-clear'],
        cwd:root,gitRollback:enabled?'exclusive-worktree':undefined},
      grant:{owner:'owner',workspace:'fixture',root},authorize:()=>approved}),
      text:vi.fn(),
      reconcileResult:async(_run,{evidence})=>evidence?.backgroundClear?{state:'succeeded',summary:'Fixture terminal proof'}:undefined,
      finalReceipt:terminalReceipt,
    });
    try{
      git('init','-q');git('config','user.name','Rundo Tests');git('config','user.email','test@example.invalid');
      await writeFile(file,'committed\n');git('add','--all');git('commit','-qm','base');
      await writeFile(file,'preexisting draft\n');
      ready=gitRollbackAvailability(root);
      const start=driver.start({runId:task,idempotencyKey:task+':start',prompt:'synthetic approved text'});
      if(!approved){
        await expect(start).rejects.toThrow();
        expect(git('for-each-ref','refs/worktree/rundo')).toBe('');
        expect(await readFile(file,'utf8')).toBe('preexisting draft\n');
        return;
      }
      const {externalId}=await start;
      if(mode==='rollback-unknown'){
        await vi.waitFor(async()=>await expect(driver.getStatus(externalId)).rejects.toThrow());
        expect(terminalReceipt).not.toHaveBeenCalled();
        expect(driver.acceptsNewRun).toBe(false);
        expect(()=>gitRollbackCommand(['preview',task],root)).toThrow('未能确认结束');
        await expect(driver.start({runId:'other',idempotencyKey:'other:start',prompt:'synthetic approved text'})).rejects.toThrow();
        expect(await readFile(file,'utf8')).toBe('preexisting draft\nworker edit\n');
        return;
      }
      await vi.waitFor(async()=>expect(await driver.getStatus(externalId)).toMatchObject({state:'succeeded'}));
      if(!enabled){
        expect(git('for-each-ref','refs/worktree/rundo')).toBe('');
        expect(()=>gitRollbackCommand(['preview',task],root)).toThrow('标识无效');
        return;
      }
      expect(terminalReceipt).toHaveBeenCalledTimes(1);
      expect(driver.acceptsNewRun).toBe(true);
      const result=gitRollbackCommand(['preview',task],root);
      expect(result.files).toEqual(['tracked.txt']);
      expect(await readFile(file,'utf8')).toBe('preexisting draft\nworker edit\n');
      gitRollbackCommand(['apply',task,'--confirm',result.confirmation!],root);
      expect(await readFile(file,'utf8')).toBe('preexisting draft\n');
    }finally{await driver.close();await rm(root,{recursive:true,force:true});}
  });

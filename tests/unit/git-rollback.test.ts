import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {gitRollbackCommand,reviewAutomaticGitRollback} from '../../packages/agent-drivers/src/node/git-rollback.ts';

describe.skipIf(process.platform==='win32')('Git task rollback with a real disposable repository',()=>{
  let dir:string;
  const git=(...args:string[])=>execFileSync('git',args,{cwd:dir,encoding:'utf8'});
  const write=(filename:string,value:string)=>writeFileSync(join(dir,filename),value);
  const read=(filename:string)=>readFileSync(join(dir,filename),'utf8');
  const cli=(...args:string[])=>gitRollbackCommand(args,dir);
  const preview=(id='job1')=>{
    const result=cli('preview',id);
    if(result.status!=='preview'||!result.confirmation)throw Error('missing preview');
    return result.confirmation;
  };
  beforeEach(()=>{
    dir=mkdtempSync(join(tmpdir(),'rundo-rollback-test-'));
    git('init','-q');git('config','user.name','Rundo Tests');git('config','user.email','test@example.invalid');
    write('main.txt','original\n');write('other.txt','other\n');git('add','--all');git('commit','-qm','base');
  });
  afterEach(()=>rmSync(dir,{recursive:true,force:true}));

  it('restores pre-task uncommitted changes without touching HEAD, stash or index',()=>{
    write('main.txt','user edit\n');
    const head=git('rev-parse','HEAD');
    cli('snapshot','job1');write('main.txt','user edit\nworker change\n');cli('seal','job1');
    expect(cli('preview','job1').files).toEqual(['main.txt']);
    expect(()=>reviewAutomaticGitRollback(dir,'job1')).toThrow('没有自动快照');
    const code=preview();
    expect(()=>cli('apply','job1','--confirm','0'.repeat(64))).toThrow('不匹配');
    cli('apply','job1','--confirm',code);
    expect(read('main.txt')).toBe('user edit\n');
    expect(git('rev-parse','HEAD')).toBe(head);
    expect(git('stash','list')).toBe('');
    expect(git('diff','--cached')).toBe('');
    expect(()=>cli('apply','job1','--confirm',code)).toThrow('不能重复');
  });

  it('refuses edits after sealing and preserves the user’s new data',()=>{
    cli('snapshot','job1');write('main.txt','worker\n');cli('seal','job1');
    const code=preview();
    write('other.txt','user after seal\n');
    expect(()=>cli('apply','job1','--confirm',code)).toThrow('工作区已改变');
    expect(read('main.txt')).toBe('worker\n');expect(read('other.txt')).toBe('user after seal\n');
  });

  it('refuses stage changes, untracked files and links',()=>{
    write('new.txt','untracked\n');
    expect(()=>cli('snapshot','job1')).toThrow('未跟踪');
    rmSync(join(dir,'new.txt'));
    cli('snapshot','job1');
    write('main.txt','staged\n');git('add','main.txt');
    expect(()=>cli('seal','job1')).toThrow('暂存区');
    git('restore','--staged','main.txt');rmSync(join(dir,'main.txt'));
    symlinkSync('other.txt',join(dir,'main.txt'));
    expect(()=>cli('seal','job1')).toThrow('普通文件');
  });

  it('refuses changed HEAD, missing sessions, invalid task IDs and duplicate snapshots',()=>{
    expect(()=>preview()).toThrow('标识无效');
    expect(()=>cli('snapshot','../job')).toThrow('用法');
    cli('snapshot','job1');
    expect(()=>cli('snapshot','job1')).toThrow('Git 操作失败');
    git('commit','--allow-empty','-qm','user commit');
    expect(()=>cli('seal','job1')).toThrow('HEAD 与任务开始时不同');
  });

  it('refuses configured executable Git filters before creating a snapshot',()=>{
    git('config','filter.fixture.clean','cat');
    expect(()=>cli('snapshot','job1')).toThrow('外部 Git 内容过滤器');
    expect(git('for-each-ref','refs/worktree/rundo')).toBe('');
  });

  it('previews and restores binary file changes, and permits a no-op run',()=>{
    writeFileSync(join(dir,'main.txt'),Buffer.from([0,255,12]));
    cli('snapshot','binary');writeFileSync(join(dir,'main.txt'),Buffer.from([0,127,3]));cli('seal','binary');
    cli('apply','binary','--confirm',preview('binary'));
    expect(readFileSync(join(dir,'main.txt'))).toEqual(Buffer.from([0,255,12]));
    cli('snapshot','noop');cli('seal','noop');
    expect(cli('apply','noop','--confirm',preview('noop')).files).toEqual([]);
  });
});

import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,realpathSync,rmdirSync} from 'node:fs';
import {basename,isAbsolute,resolve} from 'node:path';

const oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const taskId=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const maxBytes=8*1024*1024;

function git(cwd:string,args:string[],input?:Buffer,readMissing=false):Buffer|undefined{
  // Do not pass daemon credentials, alternate indexes, injected executables or Node hooks to Git.
  const env={PATH:'/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',HOME:process.env.HOME,
    XDG_CONFIG_HOME:process.env.XDG_CONFIG_HOME,LANG:'C.UTF-8'};
  const result=spawnSync('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','--no-pager',...args],{
    cwd,env:{...env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'},input,maxBuffer:maxBytes,timeout:15_000,
  });
  if(readMissing&&result.status===1)return undefined;
  if(result.status!==0)throw Error('Git 操作失败，未确认回滚结果；请检查仓库状态。');
  return result.stdout;
}

const run=(cwd:string,args:string[],input?:Buffer)=>git(cwd,args,input)!;
const line=(out:Buffer|undefined)=>out?.toString().trimEnd();
function object(value:string|undefined):string{
  if(!value||!oid.test(value))throw Error('Git 对象标识无效。');
  return value;
}

// Only for fixed, line-oriented Git output. File lists always use NUL records.
function lines(bytes:Buffer,count:number){
  const records=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\n');
  if(records.pop()!==''||records.length!==count||records.some(record=>!record))
    throw Error('Git 返回的记录不完整，已停止回滚。');
  return records;
}

const inProgress=['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer'];
function checkRepository(cwd:string):string{
  // Batch only observations within this capture. Never reuse them across the approval boundary.
  const rows=lines(run(cwd,['rev-parse',...inProgress.flatMap(name=>['--git-path',name]),'--verify','HEAD']),inProgress.length+1);
  const head=object(rows.pop());
  const config=git(cwd,['config','-z','--get-regexp','^(filter\\.|core\\.autocrlf$)'],undefined,true);
  const entries=config?.toString().split('\0').filter(Boolean)??[];
  if(entries.some(entry=>entry.startsWith('filter.')))
    throw Error('启用了外部 Git 内容过滤器的仓库不支持回滚。');
  if(entries.length&&entries.at(-1)!=='core.autocrlf\nfalse')
    throw Error('开启 Git 自动换行转换的仓库不支持回滚。');
  if(rows.some((path,i)=>basename(path)!==inProgress[i]))
    throw Error('Git 工作树状态路径无效。');
  for(const path of rows)
    if(lstatSync(resolve(cwd,path),{throwIfNoEntry:false}))throw Error('Git 合并、移植或历史编辑仍在进行。');
  return head;
}

function capture(cwd:string,includeBase=false){
  const head=checkRepository(cwd);
  // Git stash snapshots do not capture untracked files. Refuse to imply that they are protected.
  const index=run(cwd,['ls-files','--cached','--others','--exclude-standard','-v','-z']).toString().split('\0');
  if(index.pop()!=='')throw Error('Git 文件列表不完整。');
  if(index.some(row=>row.startsWith('? ')))
    throw Error('存在未跟踪文件，无法安全界定回滚范围。');
  if(run(cwd,['diff','--cached','--raw','--no-renames','--ignore-submodules=none',head,'--']).length>0)
    throw Error('暂存区必须没有改动。');
  if(index.some(row=>!row.startsWith('H ')))
    throw Error('稀疏索引、跳过文件或未解决冲突不支持回滚。');
  const snapshot=line(run(cwd,['stash','create','Rundo safety snapshot']));
  // Only validated object IDs enter the revision list. Observe HEAD again after the stash.
  const refs=[`${snapshot?object(snapshot):head}^{tree}`,...(includeBase?[head+'^{tree}']:[]),'HEAD'];
  const values=lines(run(cwd,['rev-parse',...refs]),refs.length);
  if(head!==object(values.pop()))throw Error('Git HEAD 已改变。');
  return {head,tree:object(values[0]),base:includeBase?object(values[1]):undefined};
}

const attributes=['filter','working-tree-encoding','text','eol','ident'];
function checkFiles(cwd:string,files:string[],hashes:string[]){
  for(const path of files){
    const absolute=resolve(cwd,path);
    const stat=lstatSync(absolute,{throwIfNoEntry:false});
    if(!stat?.isFile()||stat.nlink!==1||realpathSync(absolute)!==absolute)
      throw Error('有文件已被替换、硬链接或重定向，回滚已停止。');
  }
  // Check every path and attribute, in order, without spawning two processes per file.
  const attrs=run(cwd,['check-attr','-z','--stdin',...attributes],Buffer.from(files.join('\0')+'\0'));
  const expected=files.map(file=>attributes.map(key=>file+'\0'+key+'\0unspecified\0').join('')).join('');
  if(!attrs.equals(Buffer.from(expected)))
    throw Error('带 Git 内容转换属性的文件不支持回滚。');
  const objects=run(cwd,['hash-object','--no-filters','--',...files]);
  if(!objects.equals(Buffer.from(hashes.join('\n')+'\n')))
    throw Error('磁盘内容与快照不一致，回滚已停止。');
}

function paths(cwd:string,before:string,after:string):string[]{
  const bytes=run(cwd,['diff-tree','-r','--no-commit-id','--raw','-z','--no-renames','--ignore-submodules=none',before,after]);
  const rows=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\0');
  if(rows.pop()!==''||rows.length%2)throw Error('Git 变更列表不完整。');
  const files:string[]=[];
  let offset=0,bytesInBatch=0;
  const hashes:string[]=[];
  for(let i=0;i<rows.length;i+=2){
    const meta=rows[i]!,path=rows[i+1];
    const entry=/^:100(?:644|755) 100(?:644|755) [a-f0-9]+ ([a-f0-9]+) M$/.exec(meta);
    if(!entry||!path||
       path.split('/').some(part=>!part||part==='.'||part==='..'||part.toLowerCase()==='.git')||
       /[\\\x00-\x1f\x7f]/.test(path))
      throw Error('回滚仅支持已跟踪的普通文件修改；不能回滚新增、删除、链接或子模块。');
    const size=Buffer.byteLength(path)+1;
    if(hashes.length&&(hashes.length>=128||bytesInBatch+size>32*1024)){
      checkFiles(cwd,files.slice(offset),hashes);
      offset=files.length;hashes.length=0;bytesInBatch=0;
    }
    files.push(path);hashes.push(entry[1]!);bytesInBatch+=size;
  }
  if(hashes.length)checkFiles(cwd,files.slice(offset),hashes);
  return files;
}

function worktree(directory:string){
  const [root,metadata]=lines(run(directory,['rev-parse','--show-toplevel','--absolute-git-dir']),2);
  if(!root||!metadata||!isAbsolute(root)||!isAbsolute(metadata))throw Error('回滚工作区无效。');
  return {cwd:realpathSync(root),lock:resolve(metadata,'rundo-rollback.lock')};
}

/** Probe without a spawn on the coordinator's queue polling path. */
export function gitRollbackAvailability(root:string){
  const repo=process.platform!=='win32'?worktree(root):undefined;
  if(!repo||repo.cwd!==root)
    throw Error('自动快照要求受信任的 Git 工作树根目录。');
  return ()=>{
    try{return lstatSync(repo.lock,{throwIfNoEntry:false})===undefined;}
    catch{return false;}
  };
}

function acquire(lock:string){
  try{mkdirSync(lock,{mode:0o700});}
  catch{throw Error('此工作区已有运行中的快照任务，或上次运行未能确认结束。');}
  return ()=>rmdirSync(lock);
}

/** Only for worktrees explicitly reserved for one Rundo writer. Keep the lock on ambiguity. */
export function beginGitRollback(task:string,root:string){
  const repo=process.platform!=='win32'&&taskId.test(task)?worktree(root):undefined;
  if(!repo||repo.cwd!==root)
    throw Error('自动快照要求受信任的 Git 工作树根目录。');
  const release=acquire(repo.lock);
  try{perform('snapshot',task,root,undefined,'automatic');}
  catch(error){release();throw error;}
  let settled=false;
  return Object.freeze({
    finish(){
      if(settled)throw Error('快照已经结算。');
      settled=true;
      // A seal failure must not expose a partial rollback as usable. The worker has stopped.
      try{perform('seal',task,root,undefined,'automatic');}finally{release();}
    },
  });
}

export function gitRollbackCommand(args:readonly string[],workingDirectory=process.cwd()){
  const [action,id,flag,confirmation]=args;
  if(process.platform==='win32')throw Error('此回滚命令暂仅支持 macOS 和 Linux。');
  if(!id||!taskId.test(id)||!action||!['snapshot','seal','preview','apply'].includes(action)||
     (action==='apply'?(args.length!==4||flag!=='--confirm'||!/^[a-f0-9]{64}$/.test(confirmation??'')):args.length!==2))
    throw Error('用法：rundo rollback snapshot|seal|preview <任务 ID>；rundo rollback apply <任务 ID> --confirm <预览校验码>');
  const {cwd,lock}=worktree(workingDirectory);
  const release=acquire(lock);
  try{return perform(action,id,cwd,confirmation);}
  finally{release();}
}

/** Only the original automatically sealed task may be rolled back by the Web owner. */
export function reviewAutomaticGitRollback(root:string,task:string,confirmation?:string){
  const repo=taskId.test(task)?worktree(root):undefined;
  if(!repo||repo.cwd!==root)throw Error('回滚工作区无效。');
  const release=acquire(repo.lock);
  try{return perform(confirmation===undefined?'preview':'apply',task,root,confirmation,'owner');}
  finally{release();}
}

function requiredRefs(cwd:string,names:string[]){
  let bytes:Buffer;
  try{bytes=run(cwd,['show-ref','--verify','--',...names]);}
  catch{throw Error('Git 对象标识无效或无法读取。');}
  return lines(bytes,names.length).map((row,i)=>{
    const [hash,name]=row.split(' ');
    if(name!==names[i]||row!==hash+' '+name)throw Error('Git 快照引用不匹配。');
    return object(hash);
  });
}

function perform(action:string,id:string,cwd:string,confirmation?:string,source:'cli'|'automatic'|'owner'='cli'){
  const root=`refs/worktree/rundo/rollback/${id}`;
  const headRef=`${root}/head`,beforeRef=`${root}/before`,afterRef=`${root}/after`,usedRef=`${root}/applied`,automaticRef=`${root}/automatic`;
  const present=(ref:string)=>git(cwd,['show-ref','--verify','--quiet','--',ref],undefined,true)!==undefined;
  if(source==='owner'&&!present(automaticRef))throw Error('没有自动快照。');
  const live=capture(cwd,action==='snapshot');
  if(action==='snapshot'){
    paths(cwd,object(live.base),live.tree);
    // Keep the trees reachable without touching the user's stash stack.
    run(cwd,['update-ref','--stdin'],Buffer.from(
      `create ${headRef} ${live.head}\ncreate ${beforeRef} ${live.tree}\n`+(source==='automatic'?`create ${automaticRef} ${live.head}\n`:'')));
    return {taskId:id,status:'snapshot_created'};
  }
  const refs=requiredRefs(cwd,action==='seal'?[headRef,beforeRef]:[headRef,beforeRef,afterRef]);
  const head=object(refs[0]),before=object(refs[1]);
  if(live.head!==head)throw Error('Git HEAD 与任务开始时不同，禁止回滚。');
  if(present(usedRef))throw Error('该任务的回滚已执行，不能重复应用。');
  if(action==='seal'){
    if(source!=='automatic'&&present(automaticRef))throw Error('自动快照只能由原执行任务封存。');
    paths(cwd,before,live.tree);
    run(cwd,['update-ref','--stdin'],Buffer.from(`create ${afterRef} ${live.tree}\n`));
    return {taskId:id,status:'snapshot_sealed'};
  }
  const after=object(refs[2]);
  if(live.tree!==after)throw Error('任务结束后工作区已改变，禁止回滚。');
  const files=paths(cwd,before,after);
  if(source==='owner'&&(files.length>100||files.some(file=>Buffer.byteLength(file)>512)))
    throw Error('此回滚范围不适合 Web 确认，请使用本机 CLI。');
  const patch=run(cwd,['diff','--no-ext-diff','--no-textconv','--no-renames','--binary','--full-index','--src-prefix=a/','--dst-prefix=b/',after,before,'--']);
  const approval=createHash('sha256').update(JSON.stringify([cwd,id,head,before,after])).update(patch).digest('hex');
  if(action==='preview')return {taskId:id,status:'preview',files,confirmation:approval};
  if(source==='owner'&&!files.length)throw Error('没有要回滚的文件。');
  if(confirmation!==approval)throw Error('预览校验码不匹配，请重新预览。');
  if(patch.length){
    // Target only the sealed paths. Git checks the entire patch before writing, and does
    // not update HEAD or the index. This is for idle worktrees, not concurrent writers.
    const flags=['apply','--whitespace=nowarn','-p1'];
    run(cwd,[...flags,'--check','-'],patch);
    const checked=capture(cwd);
    if(checked.head!==head||checked.tree!==after)throw Error('工作区在确认期间已改变。');
    paths(cwd,before,after);
    run(cwd,[...flags,'-'],patch);
    if(capture(cwd).tree!==before)throw Error('回滚后的快照不匹配，请检查工作区。');
  }
  run(cwd,['update-ref','--stdin'],Buffer.from(`create ${usedRef} ${head}\n`));
  return {taskId:id,status:'applied',files};
}

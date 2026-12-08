import { randomUUID } from 'node:crypto';
import {ArtifactReferences} from '../../../../packages/protocol/src/index.ts';
import { initLocalPreview, previewToken } from '../../../../packages/protocol/src/local-preview.ts';
import { doctorCapabilities,doctorOffline } from './commands/doctor.ts';
import { prepareWorkspace,registerPreparedWorkspace,workspaceCommand } from './commands/workspace.ts';
import { agentCommand } from '../../../../apps/cli/src/commands/agent.ts';

const usage = [
  'pnpm rundo up --local | init [--interactive | --workspace <name> <directory>] | doctor [--offline|--capabilities] | submit <text> | status <task-id> | trace <task-id> [after] | cancel <task-id>',
  'pnpm rundo children <task-id> | tree <task-id> | inputs <task-id> | spawn <parent-id> <request-id> [--artifact <ref> --] <prompt> | approve <task-id> | reject <task-id>',
  'pnpm rundo workspace add <name> <directory> | workspace check <name> [relative-path] | workspace revoke <name> | workspace read-text <name> <relative-file> | workspace preflight <name> <inspect|read|write|execute> [relative-path]',
  'pnpm rundo schedule mock list | schedule mock stop <id> | schedule mock add <request-id> <seconds> <max-runs> -- <prompt>',
  'pnpm rundo pair mock issue <node-id> | pair mock status <node-id> | pair mock revoke <node-id> | pair mock grant <node-id> | pair mock redeem <node-id> <challenge-id> --code-stdin',
  'pnpm rundo device <mock|mock-batch> <node-id> <idle|busy> [idle|busy ...] | device worker <node-id> [seconds]',
  'pnpm rundo agent create <name> | agent validate [file] | agent add <file> | agent add --builtin <name> | agent list | agent catalog | agent plan <name> | agent install <name> <npm|pnpm|brew>',
].join('\n');
const taskCommands=new Set(['submit','status','trace','cancel','children','tree','inputs','spawn','approve','reject']);

async function main([command, value, ...extra]: string[]) {
  if (command === 'agent') {
    try {
      console.log(JSON.stringify(await agentCommand(value === undefined ? [] : [value, ...extra])));
    } catch (error) {
      // Validation errors must not print the manifest, its command, or its endpoint.
      const message = error instanceof Error && 'issues' in error
        ? 'Agent 清单或名称不符合规范'
        : error instanceof Error && 'code' in error
          ? '无法读写 Agent 清单（创建时不会覆盖现有文件）'
          : error instanceof Error ? error.message : 'Agent 清单操作失败';
      console.error(message);
      process.exitCode = 1;
    }
    return;
  }

  if(command==='workspace'){
    try{console.log(JSON.stringify(await workspaceCommand(value===undefined?[]:[value,...extra])));}
    catch(error){
      const message=error instanceof Error&&'code' in error?'无法读取或登记本地工作区':
        error instanceof Error?error.message:'本地工作区操作失败';
      console.error(message);process.exitCode=1;
    }
    return;
  }
  if(command==='init'){
    if((value===undefined&&process.stdin.isTTY&&process.stdout.isTTY)||(value==='--interactive'&&extra.length===0)){
      const {runInteractiveInit}=await import('./commands/init.ts');
      await runInteractiveInit();
      return;
    }
    if(value===undefined){
      const result=await initLocalPreview();
      console.log(JSON.stringify({localPreview:true,created:result.created}));
      return;
    }
    if(value!=='--workspace'||extra.length!==2)throw Error('用法：init [--interactive | --workspace <name> <directory>]');
    try{
      const plan=await prepareWorkspace(extra[0],extra[1]);
      const result=await initLocalPreview();
      const workspace=await registerPreparedWorkspace(plan,true);
      const {detected}=await doctorOffline();
      console.log(JSON.stringify({localPreview:true,created:result.created,workspace,detected}));
    }catch(error){
      if(error instanceof Error&&'code' in error)throw Error('无法初始化所选本地工作区。');
      throw error;
    }
    return;
  }
  if(command==='doctor'&&value!==undefined&&
    (extra.length!==0||!['--offline','--capabilities'].includes(value)))
    throw new Error('用法：doctor [--offline|--capabilities]');
  if(command==='doctor'&&value==='--offline'){
    console.log(JSON.stringify(await doctorOffline()));
    return;
  }
  const port = Number(process.env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效端口');
  const origin = 'http://127.0.0.1:' + port;

  if(command==='schedule'){
    const {mockScheduleCommand}=await import('./commands/mock-schedule.ts');
    console.log(JSON.stringify(await mockScheduleCommand(value===undefined?[]:[value,...extra],port,previewToken)));
    return;
  }
  if(command==='pair'){
    const {mockPairCommand}=await import('./commands/mock-pair.ts');
    console.log(JSON.stringify(await mockPairCommand(value===undefined?[]:[value,...extra],port,previewToken)));
    return;
  }
  if(command==='device'){
    const {mockDeviceCommand}=await import('./commands/mock-device.ts');
    console.log(JSON.stringify(await mockDeviceCommand(value===undefined?[]:[value,...extra],port,previewToken)));
    return;
  }
  if (command === 'doctor') {
    if(value==='--capabilities'){console.log(JSON.stringify(await doctorCapabilities(port)));return;}
    const response = await fetch(origin + '/health', {signal:AbortSignal.timeout(5000),redirect:'error'});
    if (!response.ok) process.exitCode = 1;
    console.log(await response.text());
    return;
  }
  if (command===undefined||!taskCommands.has(command)) {
    console.log(usage);
    if(command!==undefined&&command!=='help'&&command!=='--help')process.exitCode=1;
    return;
  }
  if(!value)throw new Error('缺少任务参数');
  const token=await previewToken();
  const request=(path:string,method:'GET'|'POST',body?:unknown)=>fetch(origin+path,{
    method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error',
  });
  const show=async (response:Response)=>{
    if(!response.ok)process.exitCode=1;
    console.log(await response.text());
  };
  if(command==='submit'){
    return show(await request('/v1/tasks','POST',{
      channel:'cli',installation:'preview',thread:'terminal',messageId:randomUUID(),text:[value,...extra].join(' '),
    }));
  }
  if(!/^[a-zA-Z0-9-]{1,128}$/.test(value))throw new Error('任务标识格式无效');
  const task='/v1/tasks/'+value;
  if(command==='trace'){
    if(extra.length>1)throw new Error('用法：trace <task-id> [after]');
    return show(await request(task+'/trace?after='+encodeURIComponent(extra[0]??'0'),'GET'));
  }
  if(command==='spawn'){
    const [requestId,...tail]=extra;
    const refs:string[]=[];
    let prompt=tail;
    if(tail[0]==='--artifact'||tail[0]==='--'){
      let i=0;
      while(tail[i]==='--artifact'&&i+1<tail.length){refs.push(tail[i+1]);i+=2;}
      if(tail[i]!=='--')throw new Error('指定产物后需要用 -- 分隔任务正文');
      prompt=tail.slice(i+1);
    }
    if(!requestId||!prompt.length)throw new Error('用法：spawn <parent-id> <request-id> [--artifact <ref> --] <prompt>');
    const artifactRefs=ArtifactReferences.safeParse(refs);
    if(!artifactRefs.success)throw new Error('子任务产物引用无效、重复或超出上限');
    return show(await request(task+'/children','POST',{requestId,prompt:prompt.join(' '),artifactRefs:artifactRefs.data}));
  }
  if(extra.length)throw new Error('该命令只接受一个任务标识');
  if(command==='inputs')return show(await request(task+'/inputs','GET'));
  if(command==='tree')return show(await request(task+'/tree','GET'));
  if(command==='children')return show(await request(task+'/children','GET'));
  if(command==='status')return show(await request(task,'GET'));
  if(command==='cancel')return show(await request(task+'/cancel','POST'));

  const detail=await request(task,'GET');
  if(!detail.ok)return show(detail);
  const {task:state}=await detail.json() as {task?:{id?:string;approval?:{id?:string;actionDigest?:string}}};
  const gate=state?.approval;
  if(state?.id!==value||typeof gate?.id!=='string'||!gate.id||typeof gate.actionDigest!=='string'||
    !/^[0-9a-f]{64}$/.test(gate.actionDigest))throw new Error('未找到该任务的审批凭据');
  // The server still checks the bound digest, even if a decision races this lookup.
  return show(await request(task+'/approval','POST',{approvalId:gate.id,actionDigest:gate.actionDigest,decision:command}));
}

try{
  await main(process.argv.slice(2));
}catch(error){
  console.error(error instanceof Error?error.message:'命令执行失败');
  process.exitCode=1;
}

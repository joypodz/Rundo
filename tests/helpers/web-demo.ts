import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,realpath,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {workspaceCommand} from './cli/legacy-preview/commands/workspace.ts';
import {agentCommand} from '../../apps/cli/src/commands/agent.ts';
import {sampleWorkbook} from '../../scripts/sample-workbook.ts';

const usage='用法：Web test fixture [--project-sample] [--built-web]（仅本机 Mock，退出后清理临时数据）';
async function seedChannel(origin:string,tokenFile:string,secret:string){
  const token=(await readFile(tokenFile,'utf8')).trim();
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('本机演练令牌未初始化。');
  const headers={authorization:'Bearer '+token};
  const read=await fetch(origin+'/v1/mock/capabilities',{headers,redirect:'error',signal:AbortSignal.timeout(1200)});
  const cap=read.ok?await read.json() as {v?:number;mode?:string;realProviders?:boolean;storage?:string;local?:{channelFixture?:boolean}}:undefined;
  if(cap?.v!==1||cap.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite'||cap.local?.channelFixture!==true)
    throw Error('本机演练未验证为独立 Mock。');
  const at=String(Math.floor(Date.now()/1000)),thread=at+'.000001';
  const body=JSON.stringify({type:'event_callback',team_id:'TFIXTURE',api_app_id:'AFIXTURE',event_id:randomUUID().replaceAll('-',''),
    event:{type:'app_mention',user:'UFIXTURE',channel:'CFIXTURE',ts:at+'.000002',thread_ts:thread,
      text:'<@UBOTFIXTURE> 本机演练：这是固定的合成审批样例。'}});
  const key=createHmac('sha256',Buffer.from(secret,'hex')).update('rundo/fixture/slack/v1').digest('hex');
  const signature='v0='+createHmac('sha256',key).update('v0:'+at+':').update(body).digest('hex');
  const reply=await fetch(origin+'/v1/mock/channels/slack',{method:'POST',redirect:'error',signal:AbortSignal.timeout(1200),
    body,headers:{...headers,'content-type':'application/json','x-slack-request-timestamp':at,'x-slack-signature':signature}});
  if(reply.status!==201)throw Error('本机演练无法建立合成审批样例。');
  await reply.arrayBuffer();
  return 'CFIXTURE:'+thread;
}
const sampleProject='demo-project',sampleName='capsule.txt',sampleAgent='demo-agent';
const reportName='demo-report.md',reportText='# 合成报告\n\n这里没有用户数据，仅用于练习批注。\n';
async function seedAgent(root:string,data:string){
  const manifest=join(root,'fixture-agent.json');
  await writeFile(manifest,JSON.stringify({
    name:sampleAgent,displayName:'演练声明',version:'0.1.0',driver:'http-sse',runtime:'cloud',
    entry:'https://example.invalid/never-dispatched',requiredEnv:[],
    authSchema:{authType:'api-key',fields:[{name:'DEMO_KEY_NAME',kind:'secret',required:true}]},
    capabilities:{tags:['text'],costTier:'low',supportsSteer:false},
  }),{mode:0o600});
  await agentCommand(['add',manifest],root,{RUNDO_DATA_DIR:data});
}
async function seedProject(origin:string,tokenFile:string){
  const token=(await readFile(tokenFile,'utf8')).trim();
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('本机演练令牌未初始化。');
  const post=(path:string,body:object)=>fetch(origin+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(1200),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
  const task=await post('/v1/mock/web-project-tasks',{
    requestId:randomUUID(),projectId:sampleProject,prompt:'本机演练：固定的合成项目样例。',
  });
  if(task.status!==201)throw Error('无法建立合成项目样例。');
  const payload=await task.json() as {task?:{id?:string;projectId?:string;approval?:{state?:string}}};
  if(!payload.task?.id||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(payload.task.id)||
    payload.task.projectId!==sampleProject||payload.task.approval?.state!=='pending')throw Error('合成项目任务未通过隔离检查。');
  const taskId=payload.task.id;
  const addArtifact=async(name:string,text:string)=>{
    const result=await post('/v1/tasks/'+taskId+'/artifacts',{requestId:randomUUID(),name,text});
    if(result.status!==201)throw Error('无法保存合成项目产物。');
    return await result.json() as {ref?:string};
  };
  await addArtifact(sampleName,'这是公开样式的本机合成示例，不包含用户数据。');
  const report=await addArtifact(reportName,reportText);
  const reportId=/^artifact:\/\/([a-f0-9-]{36})$/.exec(report.ref??'')?.[1];
  if(!reportId)throw Error('合成报告引用无效。');
  const note=await post('/v1/tasks/'+taskId+'/artifacts/'+reportId+'/annotations',{
    requestId:randomUUID(),previewDigest:createHash('sha256').update(reportText).digest('hex'),
    start:2,end:6,note:'合成批注：可显式放入新的 Mock 草稿，先不提交。',
  });
  if(note.status!==201)throw Error('无法保存合成报告批注。');
  await note.arrayBuffer();
  const plan=await post('/v1/mock/web-plans',{requestId:randomUUID(),prompt:'演练分派：先查看合成项目，再准备和复核示例。'});
  if(plan.status!==201)throw Error('无法创建待确认的模拟计划。');
  const draft=await plan.json() as {plan?:{id?:string;state?:string}};
  if(!draft.plan?.id||draft.plan.state!=='draft')throw Error('演练只允许未执行的计划草案。');
}
async function main(){
  if(process.argv.length===3&&process.argv[2]==='--help'){console.log(usage);return;}
  const options=process.argv.slice(2);
  if(new Set(options).size!==options.length||options.some(option=>!['--project-sample','--built-web'].includes(option)))throw Error(usage);
  const projectSample=options.includes('--project-sample'),builtWeb=options.includes('--built-web');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-web-demo-'))),data=join(root,'data');
  let child:ChildProcess|undefined,ended:Promise<number|null>|undefined,stopping=false;
  const interrupted=Promise.withResolvers<void>();
  const stop=()=>{stopping=true;interrupted.resolve();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    const reservation=createServer().listen(0,'127.0.0.1');
    await once(reservation,'listening');
    const port=(reservation.address() as {port:number}).port;
    await new Promise<void>((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
    if(stopping)return;
    const fixtureSecret=randomBytes(32).toString('hex');
    const origin='http://127.0.0.1:'+port,entry=fileURLToPath(new URL('./rundo-preview-cli.ts',import.meta.url));
    // Do not inherit database URLs, API keys, Node hooks, preview tokens or user workspaces.
    child=spawn(process.execPath,[entry,'up','--local'],{cwd:root,stdio:'ignore',env:{
      PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root,PORT:String(port),RUNDO_DATA_DIR:data,RUNDO_STORAGE_BACKEND:'sqlite',
      RUNDO_WEB_ASSETS:builtWeb?'built':'source',RUNDO_WEB_WORKSPACE_ALIASES:projectSample?'1':'0',
      RUNDO_PREVIEW_APPROVAL:'1',RUNDO_MOCK_DEVICE_WS:'1',RUNDO_MOCK_REQUIRE_PAIRING:'1',
      RUNDO_MOCK_SCHEDULES:'1',RUNDO_MOCK_CHANNEL_SECRET:fixtureSecret,RUNDO_MOCK_HOSTED:'1',RUNDO_MOCK_HOSTED_CREDENTIALS:'1',
    }});
    ended=new Promise(resolve=>{child!.once('exit',code=>resolve(code));child!.once('error',()=>resolve(1));});
    let ready=false;
    for(let i=0;i<80&&!stopping;i++){
      if(child.exitCode!==null||child.signalCode!==null)break;
      ready=await fetch(origin+'/health',{signal:AbortSignal.timeout(250),redirect:'error'}).then(async response=>{
        const result=await response.json() as {ok?:boolean;mode?:string};
        return response.ok&&result.ok===true&&result.mode==='mock';
      }).catch(()=>false);
      if(ready)break;
      await delay(60);
    }
    if(stopping)return;
    if(!ready)throw Error('本机 Mock 演练未启动。现有 Rundo 数据未被使用。');
    const tokenFile=join(data,'local.token'),thread=await seedChannel(origin,tokenFile,fixtureSecret);
    if(stopping)return;
    const workbook=join(root,'demo-workbook.xlsx');
    if(projectSample){
      await seedProject(origin,tokenFile);await seedAgent(root,data);
      const scratch=join(root,'synthetic-workspace');
      await mkdir(scratch,{mode:0o700});
      await workspaceCommand(['add','demo-workspace',scratch],root,{RUNDO_DATA_DIR:data});
      await writeFile(workbook,sampleWorkbook(),{flag:'wx',mode:0o600});
    }
    if(stopping)return;
    console.log('聊天演练：'+origin+'/chat');
    console.log('Web 演练：'+origin+'/__test/workspace');
    console.log('本次预览令牌文件：'+tokenFile);
    console.log('可查的 Slack 合成线程：'+thread);
    if(projectSample){
      console.log('可用 @ 引用的合成产物：'+sampleProject+' / '+sampleName);
      console.log('可用 @ 引用的合成 Agent 声明：'+sampleAgent);
      console.log('连接后可在收件箱找到一项待确认计划；项目报告 '+reportName+' 自带一条批注。');
      console.log('可选的本机合成 XLSX：'+workbook);
    }
    console.log('仅本机 Mock；Ctrl+C 退出并清理本次临时数据。');
    const code=await Promise.race([ended,interrupted.promise]);
    if(!stopping&&code!==0)throw Error('本机 Mock 演练异常结束。');
  }finally{
    process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
    if(child&&ended&&child.exitCode===null&&child.signalCode===null){
      child.kill('SIGTERM');
      const force=setTimeout(()=>child?.kill('SIGKILL'),2300);
      try{await ended;}finally{clearTimeout(force);}
    }
    await rm(root,{recursive:true,force:true});
  }
}
try{await main();}
catch(error){console.error(error instanceof Error?error.message:'本机演练失败');process.exitCode=1;}

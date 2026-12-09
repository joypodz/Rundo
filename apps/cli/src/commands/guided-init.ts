import {createInterface} from 'node:readline/promises';
import {BuiltinAgentNames} from '@rundo/protocol/agent-catalog';
import {daemonCommand} from '../daemon/command.ts';
import {builtInPlan} from './agent-plan.ts';
import {nativeAuthLabel,nativeAuthStatus,type NativeAuthStatus} from './agent-auth-status.ts';
import {interactiveInstall} from './agent-install.ts';

type Plan=Awaited<ReturnType<typeof builtInPlan>>;
type Ports=Readonly<{
  initialize():Promise<unknown>;
  discover(name:string):Promise<Plan & {nativeAuthStatus?:NativeAuthStatus}>;
  choose(lines:readonly string[]):Promise<string>;
  install(name:string,manager:string):Promise<unknown>;
}>;

/** The menu selects a recipe, not permission to run it. The installer still needs explicit confirmation. */
export async function guidedInit(port:Ports){
  const daemon=await port.initialize();
  const plans=await Promise.all(BuiltinAgentNames.map(port.discover));
  const choices=plans.flatMap(plan=>plan.available?[]:plan.options.filter(option=>option.available)
    .map(option=>({name:plan.name,manager:option.packageManager,argv:option.argv})));
  const lines=plans.map(plan=>plan.name+'：'+(plan.available?'已找到可执行文件':'未找到可执行文件')+'；'+(plan.nativeAuthStatus?nativeAuthLabel[plan.nativeAuthStatus]+'（不代表 ACP 已授权）':'登录态未检查'));
  for(const [i,choice] of choices.entries())lines.push(
    String(i+1)+'. '+choice.name+'：'+[choice.manager,...choice.argv].join(' '));
  const answer=await port.choose(lines);
  const picked=/^[1-9][0-9]?$/.test(answer)?choices[Number(answer)-1]:undefined;
  return {daemon,agents:plans,...(picked?{installation:await port.install(picked.name,picked.manager)}:{})};
}

export async function interactiveInit(env:NodeJS.ProcessEnv=process.env){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('交互初始化需要终端；无交互环境请直接运行 rundo init');
  return guidedInit({
    initialize:()=>daemonCommand(['init'],env),
    async discover(name){
      const plan=await builtInPlan(name);
      return {...plan,nativeAuthStatus:await nativeAuthStatus(name)};
    },
    async choose(lines){
      // Close this prompt before the installer opens its separate confirmation prompt.
      const tty=createInterface({input:process.stdin,output:process.stdout});
      const ended=new AbortController();
      tty.once('close',()=>ended.abort());
      const signal=AbortSignal.any([ended.signal,AbortSignal.timeout(120_000)]);
      try{return await tty.question(lines.join('\n')+'\n选择安装配方编号，直接回车跳过：',{signal});}
      catch{return '';}
      finally{tty.close();}
    },
    install:(name,manager)=>interactiveInstall(name,manager),
  });
}

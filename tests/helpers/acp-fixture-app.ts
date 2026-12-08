import {createHmac,randomBytes} from 'node:crypto';
import {WebChannelSource,type Principal} from '../../packages/protocol/src/preview.ts';
import {makeExtendedApp,type AppExtension,type TaskViewExtension} from './server/legacy-preview/app.ts';
import type {ControlPlane} from './server/legacy-preview/control-plane.ts';
import type {AcpMockDriver} from './agent-drivers/acp-mock-driver.ts';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function makeAcpFixtureApp(api:ControlPlane,authenticate:(request:Request)=>Principal|undefined,acpFixture:AcpMockDriver){
  const inAcpFixture=(task:ReturnType<ControlPlane['get']>)=>Boolean(task&&
    task.driverId===api.driverId&&task.channel===WebChannelSource.channel&&
    task.installation===WebChannelSource.installation&&task.thread===WebChannelSource.thread);
  const modelChoiceKey=acpFixture.allowsSyntheticModelChoice()?randomBytes(32):undefined;
  const mount:AppExtension=app=>{
    const issueModelChoice=(who:Principal,taskId:string,fence:string,category:string,configId:string,value:string)=>
      createHmac('sha256',modelChoiceKey!).update(JSON.stringify(['fixture-model-choice-v1',who.tenant,who.actor,taskId,
        fence,category,configId,value])).digest('hex');
    app.get('/v1/tasks/:id/mock-session-models',c=>{
      const who=c.get('principal'),id=c.req.param('id'),task=uuid.test(id)?api.get(who,id):undefined;
      if(!task||!inAcpFixture(task))return c.json({error:'任务或模型选项不存在'},404);
      const available=task.state==='running'&&task.externalId?task.externalId:undefined;
      const editable=modelChoiceKey&&available?acpFixture.getSyntheticModelChoiceCatalog(available):undefined;
      const catalog=editable?.catalog??(available?acpFixture.getSessionModelOptions(available):undefined);
      const groups=catalog?.status==='available'?catalog.options.map(option=>{
        const choices=option.options.flatMap(row=>'choices' in row?row.choices:[row]);
        return {category:option.category,name:option.name,choices:choices.map(choice=>{
          const current=choice.value===option.currentValue;
          return {name:choice.name,current,...(editable&&!current?
            {choiceKey:issueModelChoice(who,task.id,editable.fence,option.category,option.configId,choice.value)}:{})};
        })};
      }):[];
      return c.json({mockOnly:true,source:'synthetic-acp-v2',readOnly:!editable,taskId:task.id,groups});
    });
    if(modelChoiceKey)app.post('/v1/tasks/:id/mock-session-models/choice',async c=>{
      const who=c.get('principal'),id=c.req.param('id'),task=uuid.test(id)?api.get(who,id):undefined;
      if(!task||!inAcpFixture(task))return c.json({error:'任务或模型选项不存在'},404);
      const input:unknown=await c.req.json().catch(()=>null);
      const choiceKey=input&&typeof input==='object'&&Object.keys(input).length===1&&'choiceKey' in input?input.choiceKey:null;
      if(typeof choiceKey!=='string'||!/^[a-f0-9]{64}$/.test(choiceKey))return c.json({error:'模拟选择格式无效'},400);
      const editable=task.state==='running'&&!task.cancelPending&&task.externalId?
        acpFixture.getSyntheticModelChoiceCatalog(task.externalId):undefined;
      if(!editable||!task.externalId)return c.json({error:'没有可写的原模拟会话'},409);
      for(const option of editable.catalog.options){
        const choices=option.options.flatMap(row=>'choices' in row?row.choices:[row]);
        const choice=choices.find(({value})=>value!==option.currentValue&&choiceKey===
          issueModelChoice(who,task.id,editable.fence,option.category,option.configId,value));
        if(!choice)continue;
        try{
          const outcome=await acpFixture.chooseSyntheticSessionModel(task.externalId,editable.fence,
            {category:option.category,configId:option.configId,value:choice.value});
          return c.json({mockOnly:true,status:outcome.status},outcome.status==='confirmed'?200:409);
        }catch{return c.json({error:'模拟选项已变化，请重新读取'},409);}
      }
      return c.json({error:'模拟选项已变化，请重新读取'},409);
    });
  };
  const view:TaskViewExtension=task=>{
    const flags:Record<string,true>={};
    if(inAcpFixture(task))flags.mockSessionModels=true;
    return flags;
  };
  return makeExtendedApp([mount],[view],api,authenticate);
}

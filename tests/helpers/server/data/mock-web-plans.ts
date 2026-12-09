import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {MockWebPlanConfirm,MockWebPlanCreate,MockWebPlanEdit,Principal} from '../../protocol/preview.ts';

const labels={inspect:'检查任务输入',prepare:'生成模拟结果',check:'复核模拟结果'} as const;
export const mockWebStepIds=['inspect','prepare','check'] as const;
export type MockWebPlanStepId=typeof mockWebStepIds[number];
export type MockWebPlanStep={id:MockWebPlanStepId;enabled:boolean;node:'local'|'cloud'};
export const allMockWebSteps=7;
export const mockWebStepBit=(id:MockWebPlanStepId)=>1<<mockWebStepIds.indexOf(id);
const initial:MockWebPlanStep[]=[{id:'inspect',enabled:true,node:'local'},{id:'prepare',enabled:true,node:'cloud'},{id:'check',enabled:true,node:'local'}];
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
type Row={id:string;prompt:string;revision:number;digest:string;choices:string;confirmation:string|null;taskIds:string|null;rootTaskId:string|null;allowedMask:number|null};

export class MockWebPlans {
  private readonly db:DatabaseSync;
  constructor(db:DatabaseSync){
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_web_plans (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL,
      prompt TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL, choices TEXT NOT NULL,
      confirmation TEXT, task_ids TEXT, UNIQUE(tenant,actor,request_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_plan_step_limits (
      plan_id TEXT PRIMARY KEY REFERENCES mock_web_plans(id),allowed_mask INTEGER NOT NULL CHECK(allowed_mask BETWEEN 1 AND 6)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_plan_roots (
      plan_id TEXT PRIMARY KEY REFERENCES mock_web_plans(id),root_task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id)
    ) WITHOUT ROWID;`);
  }
  private load(who:Principal,id:string){
    return this.db.prepare('SELECT p.id,p.prompt,p.revision,p.digest,p.choices,p.confirmation,p.task_ids AS taskIds,r.root_task_id AS rootTaskId,l.allowed_mask AS allowedMask FROM mock_web_plans p LEFT JOIN mock_web_plan_roots r ON r.plan_id=p.id LEFT JOIN mock_web_plan_step_limits l ON l.plan_id=p.id WHERE p.id=? AND p.tenant=? AND p.actor=?')
      .get(id,who.tenant,who.actor) as Row|undefined;
  }
  private view(row:Row) {
    return {id:row.id,revision:row.revision,digest:row.digest,state:row.confirmation?'confirmed':'draft',
      mockOnly:true,...(row.rootTaskId?{rootTaskId:row.rootTaskId}:{}),steps:(JSON.parse(row.choices) as MockWebPlanStep[]).map(step=>({...step,label:labels[step.id],...(!(mockWebStepBit(step.id)&(row.allowedMask??allMockWebSteps))&&{available:false as const})})),
      tasks:row.taskIds?JSON.parse(row.taskIds) as string[]:[]};
  }
  pending(who:Principal){
    return this.db.prepare(`SELECT id,revision FROM mock_web_plans
      WHERE tenant=? AND actor=? AND confirmation IS NULL ORDER BY id LIMIT 11`).all(who.tenant,who.actor);
  }
  read(who:Principal,id:string){
    const row=this.load(who,id);
    return row?this.view(row):undefined;
  }
  create(who:Principal,input:MockWebPlanCreate,allowedMask=allMockWebSteps){
    const known=this.db.prepare('SELECT id,prompt FROM mock_web_plans WHERE tenant=? AND actor=? AND request_id=?')
      .get(who.tenant,who.actor,input.requestId);
    if(known)return known.prompt===input.prompt?{plan:this.read(who,String(known.id)),duplicate:true}:undefined;
    const count=this.db.prepare('SELECT COUNT(*) AS n FROM mock_web_plans WHERE tenant=? AND actor=?').get(who.tenant,who.actor);
    if(Number(count?.n)>=128)return undefined;
    const id=randomUUID(),choices=initial.map(step=>({...step,enabled:Boolean(mockWebStepBit(step.id)&allowedMask)}));
    const version=digest([id,1,input.prompt,choices,allowedMask]);
    this.db.prepare('INSERT INTO mock_web_plans VALUES(?,?,?,?,?,1,?,?,NULL,NULL)')
      .run(id,who.tenant,who.actor,input.requestId,input.prompt,version,JSON.stringify(choices));
    if(allowedMask!==allMockWebSteps)this.db.prepare('INSERT INTO mock_web_plan_step_limits VALUES(?,?)').run(id,allowedMask);
    return {plan:this.read(who,id),duplicate:false};
  }
  edit(who:Principal,id:string,input:MockWebPlanEdit){
    const row=this.load(who,id);
    if(!row)return {kind:'missing'} as const;
    if(row.confirmation||row.revision!==input.revision||row.digest!==input.digest||row.revision>=1000)
      return {kind:'conflict'} as const;
    const choices=initial.map(step=>input.choices.find(choice=>choice.id===step.id));
    if(choices.some(choice=>!choice)||!choices.some(choice=>choice?.enabled))return {kind:'invalid'} as const;
    const allowedMask=row.allowedMask??allMockWebSteps;
    if(choices.some(choice=>choice?.enabled&&!(mockWebStepBit(choice.id)&allowedMask)))return {kind:'invalid'} as const;
    const revision=row.revision+1,version=digest([id,revision,row.prompt,choices,allowedMask]);
    this.db.prepare('UPDATE mock_web_plans SET revision=?,digest=?,choices=? WHERE id=?')
      .run(revision,version,JSON.stringify(choices),id);
    return {kind:'ok',plan:this.read(who,id)} as const;
  }
  confirm(who:Principal,id:string,input:MockWebPlanConfirm,admit:(prompt:string,workers:number)=>string){
    const row=this.load(who,id);
    if(!row)return {kind:'missing'} as const;
    if(row.revision!==input.revision||row.digest!==input.digest)return {kind:'conflict'} as const;
    if(row.confirmation)return row.confirmation===input.requestId?{kind:'ok',plan:this.view(row),duplicate:true} as const:
      {kind:'conflict'} as const;
    const workers=(JSON.parse(row.choices) as MockWebPlanStep[]).filter(step=>step.enabled).length;
    const root=admit(row.prompt,workers);
    this.db.prepare('INSERT INTO mock_web_plan_roots VALUES(?,?)').run(id,root);
    this.db.prepare('UPDATE mock_web_plans SET confirmation=? WHERE id=?').run(input.requestId,id);
    return {kind:'ok',plan:this.read(who,id),duplicate:false} as const;
  }
  beginWorkers(who:Principal,root:string,spawn:(planId:string,step:MockWebPlanStep,prompt:string)=>string){
    const link=this.db.prepare('SELECT plan_id FROM mock_web_plan_roots WHERE root_task_id=?').get(root);
    if(!link)return;
    const row=this.load(who,String(link.plan_id));
    if(!row?.confirmation||row.taskIds!==null)return;
    const allowedMask=row.allowedMask??allMockWebSteps;
    const enabled=(JSON.parse(row.choices) as MockWebPlanStep[]).filter(step=>step.enabled);
    if(enabled.some(step=>!(mockWebStepBit(step.id)&allowedMask)))throw Error('Invalid bound Mock template');
    const ids=enabled.map(step=>spawn(row.id,step,row.prompt));
    this.db.prepare('UPDATE mock_web_plans SET task_ids=? WHERE id=?').run(JSON.stringify(ids),row.id);
  }

}

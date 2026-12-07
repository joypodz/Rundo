import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {MockWebPlanConfirm,MockWebPlanCreate,MockWebPlanEdit,Principal} from '@rundo/protocol';

const labels={inspect:'检查任务输入',prepare:'生成模拟结果',check:'复核模拟结果'} as const;
export type MockWebPlanStep={id:keyof typeof labels;enabled:boolean;node:'local'|'cloud'};
const initial:MockWebPlanStep[]=[{id:'inspect',enabled:true,node:'local'},{id:'prepare',enabled:true,node:'cloud'},{id:'check',enabled:true,node:'local'}];
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
type Row={id:string;prompt:string;revision:number;digest:string;choices:string;confirmation:string|null;taskIds:string|null;rootTaskId:string|null};

export class MockWebPlans {
  private readonly db:DatabaseSync;
  constructor(db:DatabaseSync){
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS mock_web_plans (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL,
      prompt TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL, choices TEXT NOT NULL,
      confirmation TEXT, task_ids TEXT, UNIQUE(tenant,actor,request_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS mock_web_plan_roots (
      plan_id TEXT PRIMARY KEY REFERENCES mock_web_plans(id),root_task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id)
    ) WITHOUT ROWID;`);
  }
  private load(who:Principal,id:string){
    return this.db.prepare('SELECT p.id,p.prompt,p.revision,p.digest,p.choices,p.confirmation,p.task_ids AS taskIds,r.root_task_id AS rootTaskId FROM mock_web_plans p LEFT JOIN mock_web_plan_roots r ON r.plan_id=p.id WHERE p.id=? AND p.tenant=? AND p.actor=?')
      .get(id,who.tenant,who.actor) as Row|undefined;
  }
  private view(row:Row) {
    return {id:row.id,revision:row.revision,digest:row.digest,state:row.confirmation?'confirmed':'draft',
      mockOnly:true,...(row.rootTaskId?{rootTaskId:row.rootTaskId}:{}),steps:(JSON.parse(row.choices) as MockWebPlanStep[]).map(step=>({...step,label:labels[step.id]})),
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
  create(who:Principal,input:MockWebPlanCreate){
    const known=this.db.prepare('SELECT id,prompt FROM mock_web_plans WHERE tenant=? AND actor=? AND request_id=?')
      .get(who.tenant,who.actor,input.requestId);
    if(known)return known.prompt===input.prompt?{plan:this.read(who,String(known.id)),duplicate:true}:undefined;
    const count=this.db.prepare('SELECT COUNT(*) AS n FROM mock_web_plans WHERE tenant=? AND actor=?').get(who.tenant,who.actor);
    if(Number(count?.n)>=128)return undefined;
    const id=randomUUID(),version=digest([id,1,input.prompt,initial]);
    this.db.prepare('INSERT INTO mock_web_plans VALUES(?,?,?,?,?,1,?,?,NULL,NULL)')
      .run(id,who.tenant,who.actor,input.requestId,input.prompt,version,JSON.stringify(initial));
    return {plan:this.read(who,id),duplicate:false};
  }
  edit(who:Principal,id:string,input:MockWebPlanEdit){
    const row=this.load(who,id);
    if(!row)return {kind:'missing'} as const;
    if(row.confirmation||row.revision!==input.revision||row.digest!==input.digest||row.revision>=1000)
      return {kind:'conflict'} as const;
    const choices=initial.map(step=>input.choices.find(choice=>choice.id===step.id));
    if(choices.some(choice=>!choice)||!choices.some(choice=>choice?.enabled))return {kind:'invalid'} as const;
    const revision=row.revision+1,version=digest([id,revision,row.prompt,choices]);
    this.db.prepare('UPDATE mock_web_plans SET revision=?,digest=?,choices=? WHERE id=?')
      .run(revision,version,JSON.stringify(choices),id);
    return {kind:'ok',plan:this.read(who,id)} as const;
  }
  confirm(who:Principal,id:string,input:MockWebPlanConfirm,admit:(prompt:string)=>string){
    const row=this.load(who,id);
    if(!row)return {kind:'missing'} as const;
    if(row.revision!==input.revision||row.digest!==input.digest)return {kind:'conflict'} as const;
    if(row.confirmation)return row.confirmation===input.requestId?{kind:'ok',plan:this.view(row),duplicate:true} as const:
      {kind:'conflict'} as const;
    const root=admit(row.prompt);
    this.db.prepare('INSERT INTO mock_web_plan_roots VALUES(?,?)').run(id,root);
    this.db.prepare('UPDATE mock_web_plans SET confirmation=? WHERE id=?').run(input.requestId,id);
    return {kind:'ok',plan:this.read(who,id),duplicate:false} as const;
  }
  beginWorkers(who:Principal,root:string,spawn:(planId:string,step:MockWebPlanStep,prompt:string)=>string){
    const link=this.db.prepare('SELECT plan_id FROM mock_web_plan_roots WHERE root_task_id=?').get(root);
    if(!link)return;
    const row=this.load(who,String(link.plan_id));
    if(!row?.confirmation||row.taskIds!==null)return;
    const ids=(JSON.parse(row.choices) as MockWebPlanStep[]).filter(step=>step.enabled).map(step=>spawn(row.id,step,row.prompt));
    this.db.prepare('UPDATE mock_web_plans SET task_ids=? WHERE id=?').run(JSON.stringify(ids),row.id);
  }

}

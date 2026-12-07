import {createHash,randomUUID} from 'node:crypto';
import {ExternalScope,Inbound,Principal} from '@rundo/protocol';
import {Conflict} from './index.ts';
import {PostgresExecutionRepository,postgresExecutionMigration} from './postgres-execution.ts';
import type {Queryable} from './postgres-outbox.ts';

export const postgresIntakeMigration=postgresExecutionMigration+`
  CREATE TABLE IF NOT EXISTS rundo_inbox (
    tenant text NOT NULL,channel text NOT NULL,installation text NOT NULL,thread text NOT NULL,message_id text NOT NULL,
    task_id text NOT NULL UNIQUE REFERENCES rundo_tasks(id) DEFERRABLE INITIALLY DEFERRED,
    digest text NOT NULL,external_source boolean NOT NULL,
    PRIMARY KEY(tenant,channel,installation,thread,message_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS rundo_inbox_telegram_update ON rundo_inbox(tenant,channel,installation,message_id)
    WHERE channel='telegram' AND external_source;
`;

const source='tenant=$1 AND channel=$2 AND installation=$3 AND thread=$4 AND message_id=$5';
const fingerprint=(parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export class PostgresIntake {
  private readonly database:Queryable;
  private readonly execution:PostgresExecutionRepository;
  private readonly now:()=>number;
  constructor(database:Queryable,now=Date.now){
    this.database=database;this.execution=new PostgresExecutionRepository(database,now);this.now=now;
  }
  async receive(who:Principal,message:Inbound,driverId:string,approvalTtlMs?:number,external=false){
    const actor=Principal.parse(who),input=Inbound.parse(message);
    const scope=ExternalScope.safeParse({tenant:actor.tenant,channel:input.channel,installation:input.installation});
    if(scope.success!==external)throw new Conflict('入站渠道与接单方式不匹配');
    if(approvalTtlMs!==undefined&&(!Number.isSafeInteger(approvalTtlMs)||approvalTtlMs<=0||approvalTtlMs>86_400_000))
      throw Error('审批期限配置无效');
    if(!driverId||driverId.length>128)throw Error('执行驱动标识无效');
    const bind=[actor.tenant,input.channel,input.installation,input.thread,input.messageId] as const;
    const id=randomUUID(),digest=fingerprint([actor.actor,input.text]),gate=randomUUID();
    const expires=approvalTtlMs===undefined?null:this.now()+approvalTtlMs;
    const actionDigest=fingerprint(['start',actor.tenant,actor.actor,id,driverId,input.text]);
    // The deferred FK lets the inbox choose a single winner before creating its task, gate and receipt.
    const created=await this.database.query<{id:string}>(`
      WITH admitted AS (
        INSERT INTO rundo_inbox VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT DO NOTHING RETURNING task_id
      ), task AS (
        INSERT INTO rundo_tasks(id,tenant,actor,channel,installation,thread,text,driver_id,external_source)
        SELECT task_id,$1,$9,$2,$3,$4,$10,$11,$8 FROM admitted RETURNING id
      ), approval AS (
        INSERT INTO rundo_approvals SELECT $12,id,$13,$14::bigint,'pending' FROM task WHERE $14::bigint IS NOT NULL
      ), receipt AS (
        INSERT INTO rundo_task_receipts SELECT id||':accepted',id,'accepted','queued' FROM task
      )
      SELECT id FROM task
    `,[...bind,id,digest,external,actor.actor,input.text,driverId,gate,actionDigest,expires]);
    let taskId=created.rows[0]?.id;
    const duplicate=!taskId;
    if(!taskId){
      // A new statement at READ COMMITTED sees the winning transaction after a conflicting insert waited.
      const telegram=input.channel==='telegram'&&external;
      const scoped=telegram?'tenant=$1 AND channel=$2 AND installation=$3 AND message_id=$4 AND external_source':source;
      const args=telegram?[actor.tenant,input.channel,input.installation,input.messageId]:[...bind];
      const prior=(await this.database.query<{task_id:string;digest:string;external_source:boolean;thread:string}>(`
        SELECT task_id,digest,external_source,thread FROM rundo_inbox WHERE ${scoped}
      `,args)).rows[0];
      if(!prior)throw Error('无法读取原接单记录');
      if(prior.digest!==digest||prior.external_source!==external||prior.thread!==input.thread)
        throw new Conflict('消息标识已用于不同请求或话题');
      taskId=prior.task_id;
    }
    const task=await this.execution.get(actor,taskId);
    if(!task)throw Error('无法读取接单结果');
    return {task,duplicate};
  }
}

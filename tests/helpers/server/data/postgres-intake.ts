import {createHash,randomUUID} from 'node:crypto';
import {ExternalScope,Inbound,Principal,ProtocolFixtureSources,type RunState} from '../../protocol/preview.ts';
import {Conflict} from './index.ts';
import {mockGitHubSource,requireMockGitHub,requireMockGitHubApproval,requireMockGitHubStop} from './mock-github.ts';
import {PostgresExecutionRepository,postgresExecutionMigration} from './postgres-execution.ts';
import type {Queryable} from '../../../../packages/db/src/postgres/queryable.ts';

export const postgresIntakeMigration=postgresExecutionMigration+`
  CREATE TABLE IF NOT EXISTS rundo_inbox (
    tenant text NOT NULL,channel text NOT NULL,installation text NOT NULL,thread text NOT NULL,message_id text NOT NULL,
    task_id text NOT NULL UNIQUE REFERENCES rundo_tasks(id) DEFERRABLE INITIALLY DEFERRED,
    digest text NOT NULL,external_source boolean NOT NULL,
    PRIMARY KEY(tenant,channel,installation,thread,message_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS rundo_inbox_telegram_update ON rundo_inbox(tenant,channel,installation,message_id)
    WHERE channel='telegram' AND external_source;
  CREATE TABLE IF NOT EXISTS rundo_mock_github_deliveries(
    tenant text NOT NULL,delivery text NOT NULL,actor text NOT NULL,thread text NOT NULL,comment_id text NOT NULL,
    task_id text NOT NULL REFERENCES rundo_tasks(id),PRIMARY KEY(tenant,delivery)
  );
  CREATE INDEX IF NOT EXISTS rundo_mock_github_task ON rundo_mock_github_deliveries(task_id);
  CREATE INDEX IF NOT EXISTS rundo_mock_github_comment ON rundo_mock_github_deliveries(tenant,comment_id);

  CREATE TABLE IF NOT EXISTS rundo_mock_channel_controls(
    tenant text NOT NULL,channel text NOT NULL,installation text NOT NULL,message_id text NOT NULL,
    actor text NOT NULL, thread text NOT NULL, task_id text NOT NULL REFERENCES rundo_tasks(id),
    PRIMARY KEY(tenant,channel,installation,message_id)
  );
  CREATE INDEX IF NOT EXISTS rundo_mock_channel_control_task ON rundo_mock_channel_controls(task_id);

  CREATE OR REPLACE FUNCTION rundo_lock_channel_event(text,text,text,text) RETURNS void LANGUAGE sql AS $event_lock$
    SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array($1,$2,$3,$4)::text,4780138951));
  $event_lock$;

  CREATE OR REPLACE FUNCTION rundo_enforce_channel_admission() RETURNS trigger LANGUAGE plpgsql AS $channel_admit$
  BEGIN
    IF NEW.external_source THEN
      PERFORM rundo_lock_channel_event(NEW.tenant,NEW.channel,NEW.installation,NEW.message_id);
      IF EXISTS(SELECT 1 FROM rundo_mock_channel_controls c WHERE c.tenant=NEW.tenant AND c.channel=NEW.channel
        AND c.installation=NEW.installation AND c.message_id=NEW.message_id) THEN
        RAISE EXCEPTION 'Mock channel event already used for control' USING ERRCODE='RU001';
      END IF;
    END IF;
    RETURN NEW;
  END;
  $channel_admit$;
  CREATE OR REPLACE TRIGGER rundo_mock_channel_admission BEFORE INSERT ON rundo_inbox
    FOR EACH ROW EXECUTE FUNCTION rundo_enforce_channel_admission();

  CREATE OR REPLACE FUNCTION rundo_stop_mock_thread(
    p_tenant text,p_actor text,p_channel text,p_installation text,p_thread text,p_message text,p_id text,p_now bigint
  ) RETURNS TABLE(task_state text,is_duplicate boolean) LANGUAGE plpgsql AS $channel_stop$
  DECLARE
    prior_control rundo_mock_channel_controls%ROWTYPE;
    target_task rundo_tasks%ROWTYPE;
  BEGIN
    PERFORM rundo_lock_channel_event(p_tenant,p_channel,p_installation,p_message);
    SELECT * INTO prior_control FROM rundo_mock_channel_controls c WHERE c.tenant=p_tenant AND c.channel=p_channel
      AND c.installation=p_installation AND c.message_id=p_message;
    IF prior_control.task_id IS NOT NULL AND
      (prior_control.actor<>p_actor OR prior_control.thread<>p_thread OR prior_control.task_id<>p_id) THEN
      RAISE EXCEPTION 'Mock control replay scope mismatch' USING ERRCODE='RU001';
    END IF;
    -- Serializes changes and the per-target cap; no lock is taken for an unauthorized target.
    SELECT * INTO target_task FROM rundo_tasks t WHERE t.id=p_id AND t.tenant=p_tenant AND t.actor=p_actor
      AND t.channel=p_channel AND t.installation=p_installation AND t.thread=p_thread
      AND t.external_source AND t.driver_id='preview-mock' FOR UPDATE;
    IF target_task.id IS NULL THEN RETURN; END IF;
    IF prior_control.task_id IS NOT NULL THEN
      RETURN QUERY SELECT target_task.state,true;
      RETURN;
    END IF;
    IF EXISTS(SELECT 1 FROM rundo_inbox i WHERE i.tenant=p_tenant AND i.channel=p_channel
      AND i.installation=p_installation AND i.message_id=p_message) THEN
      RAISE EXCEPTION 'Mock channel event already used for admission' USING ERRCODE='RU001';
    END IF;
    IF (SELECT count(*) FROM rundo_mock_channel_controls c WHERE c.task_id=p_id)>=32 THEN
      RAISE EXCEPTION 'Mock control history full' USING ERRCODE='RU002';
    END IF;
    INSERT INTO rundo_mock_channel_controls VALUES(p_tenant,p_channel,p_installation,p_message,p_actor,p_thread,p_id);
    PERFORM rundo_request_task_cancel(p_tenant,p_actor,p_id,p_now);
    RETURN QUERY SELECT t.state,false FROM rundo_tasks t WHERE t.id=p_id;
  END;
  $channel_stop$;
`;

const sqlState=(error:unknown)=>error&&typeof error==='object'&&'code' in error?error.code:undefined;
const source='tenant=$1 AND channel=$2 AND installation=$3 AND thread=$4 AND message_id=$5';
const fingerprint=(parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');

type Borrow=()=>Promise<Queryable&{release(destroy?:boolean):void}>;

export class PostgresIntake {
  private readonly database:Queryable;
  private readonly execution:PostgresExecutionRepository;
  private readonly now:()=>number;
  constructor(database:Queryable,now=Date.now){
    this.database=database;this.execution=new PostgresExecutionRepository(database,now);this.now=now;
  }
  async receive(who:Principal,message:Inbound,driverId:string,approvalTtlMs?:number,external=false){
    if(mockGitHubSource(message))
      throw new Conflict('GitHub 模拟安装需要专用签名接单');
    return this.receiveInbound(who,message,driverId,approvalTtlMs,external);
  }
  private async receiveInbound(who:Principal,message:Inbound,driverId:string,approvalTtlMs?:number,external=false){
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
    `,[...bind,id,digest,external,actor.actor,input.text,driverId,gate,actionDigest,expires]).catch(error=>{
      if(sqlState(error)==='RU001')throw new Conflict('渠道消息已用于控制');
      throw error;
    });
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
  async receiveMockGitHub(
    who:Principal,event:Inbound,delivery:string,approvalTtlMs:number,
    connect:Borrow,
  ){
    requireMockGitHubApproval(approvalTtlMs);
    const result=await this.bindMockGitHub(who,event,delivery,connect,async(db,owner,input)=>{
      const saved=await db.receiveInbound(owner,input,'preview-mock',approvalTtlMs,true);
      return {taskId:saved.task.id,saved};
    });
    return result!.saved;
  }
  async stopMockGitHub(who:Principal,event:Inbound,delivery:string,id:string,connect:Borrow){
    requireMockGitHubStop(event,id);
    return this.bindMockGitHub(who,event,delivery,connect,(db,owner,input)=>db.stopInbound(owner,input,id));
  }
  private async bindMockGitHub<T extends {taskId:string}>(who:Principal,event:Inbound,delivery:string,connect:Borrow,
    perform:(db:PostgresIntake,owner:Principal,input:Inbound)=>Promise<T|undefined>,
  ){
    const owner=Principal.parse(who),input=Inbound.parse(event);
    requireMockGitHub(input,delivery);
    const connection=await connect();
    let destroy=false;
    try{
      await connection.query('BEGIN ISOLATION LEVEL READ COMMITTED',[]);
      // Two disjoint lock namespaces in one fixed order. At READ COMMITTED,
      // subsequent reads see the winner after waiting, even for a competing alias.
      await connection.query('SELECT pg_advisory_xact_lock(25141001,hashtext(jsonb_build_array($1::text,$2::text)::text))',
        [owner.tenant,delivery]);
      await connection.query('SELECT pg_advisory_xact_lock(25141002,hashtext(jsonb_build_array($1::text,$2::text)::text))',
        [owner.tenant,input.messageId]);
      const alias=(await connection.query<{actor:string;thread:string;commentId:string;taskId:string}>(`
        SELECT actor,thread,comment_id AS "commentId",task_id AS "taskId" FROM rundo_mock_github_deliveries WHERE tenant=$1 AND delivery=$2
      `,[owner.tenant,delivery])).rows[0];
      if(alias&&(alias.actor!==owner.actor||alias.thread!==input.thread||alias.commentId!==input.messageId))
        throw new Conflict('GitHub 模拟投递已绑定其他评论');
      const comment=(await connection.query<{actor:string;thread:string;taskId:string}>(`
        SELECT actor,thread,task_id AS "taskId" FROM rundo_mock_github_deliveries WHERE tenant=$1 AND comment_id=$2 LIMIT 1
      `,[owner.tenant,input.messageId])).rows[0];
      if(comment&&(comment.actor!==owner.actor||comment.thread!==input.thread))
        throw new Conflict('GitHub 模拟评论已绑定其他议题或操作者');
      const saved=await perform(new PostgresIntake(connection,this.now),owner,input);
      if(!saved){await connection.query('ROLLBACK',[]);return undefined;}
      if((comment&&comment.taskId!==saved.taskId)||(alias&&alias.taskId!==saved.taskId))
        throw new Conflict('GitHub 模拟评论已绑定其他任务');
      if(!alias){
        const count=await connection.query<{n:number}>(`SELECT count(*)::integer AS n FROM rundo_mock_github_deliveries WHERE tenant=$1 AND comment_id=$2`,
          [owner.tenant,input.messageId]);
        if((count.rows[0]?.n??8)>=8)throw new Conflict('GitHub 模拟投递关联达到上限');
        await connection.query(`INSERT INTO rundo_mock_github_deliveries VALUES($1,$2,$3,$4,$5,$6)`,
          [owner.tenant,delivery,owner.actor,input.thread,input.messageId,saved.taskId]);
      }
      await connection.query('COMMIT',[]);
      return saved;
    }catch(error){
      try{await connection.query('ROLLBACK',[]);}catch{destroy=true;}
      throw error;
    }finally{connection.release(destroy);}
  }
  async stopFromMockThread(who:Principal,event:Inbound,id:string){
    if(mockGitHubSource(event))throw new Conflict('GitHub 模拟安装需要专用签名控制');
    return this.stopInbound(who,event,id);
  }
  private async stopInbound(who:Principal,event:Inbound,id:string){
    const person=Principal.parse(who),message=Inbound.parse(event);
    const declared=Object.values(ProtocolFixtureSources).find(source=>source.channel===message.channel);
    if(!declared||declared.installation!==message.installation||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))return undefined;
    try{
      const {rows}=await this.database.query<{state:RunState;duplicate:boolean}>(`
        SELECT task_state AS state,is_duplicate AS duplicate FROM rundo_stop_mock_thread($1,$2,$3,$4,$5,$6,$7,$8)
      `,[person.tenant,person.actor,message.channel,message.installation,message.thread,message.messageId,id,this.now()]);
      const result=rows[0];
      return result?{taskId:id,...result}:undefined;
    }catch(error){
      if(sqlState(error)==='RU001')throw new Conflict('渠道消息已绑定其他请求、任务或线程');
      if(sqlState(error)==='RU002')throw new Conflict('模拟渠道控制记录达到上限');
      throw error;
    }
  }

}

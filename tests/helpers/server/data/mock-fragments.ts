import {messageWindowDueAt} from '../../../../packages/core/src/index.ts';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {MockFragmentPrefix,type Inbound,type Principal} from '../../protocol/preview.ts';
import {Conflict} from './index.ts';

const maxParts=8,maxChars=12_000,maxBytes=16*1024;
export const mockFragmentsMigration=`
  CREATE TABLE IF NOT EXISTS mock_fragment_groups(
    id TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,channel TEXT NOT NULL,installation TEXT NOT NULL,
    thread TEXT NOT NULL,text TEXT NOT NULL,parts INTEGER NOT NULL CHECK(parts BETWEEN 1 AND 8),
    first_at INTEGER NOT NULL,due_at INTEGER NOT NULL,task_id TEXT REFERENCES tasks(id),
    CHECK(channel IN ('slack','feishu')),CHECK(due_at>=first_at)
  );
  CREATE TABLE IF NOT EXISTS mock_fragment_parts(
    tenant TEXT NOT NULL,channel TEXT NOT NULL,installation TEXT NOT NULL,thread TEXT NOT NULL,
    message_id TEXT NOT NULL,digest TEXT NOT NULL,group_id TEXT NOT NULL REFERENCES mock_fragment_groups(id),
    PRIMARY KEY(tenant,channel,installation,thread,message_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mock_fragment_due ON mock_fragment_groups(due_at,id) WHERE task_id IS NULL;
  CREATE INDEX IF NOT EXISTS mock_fragment_scope ON mock_fragment_groups(tenant,actor,channel,installation,thread)
    WHERE task_id IS NULL;
`;
const source='tenant=? AND channel=? AND installation=? AND thread=? AND message_id=?';
const fits=(text:string)=>text.length<=maxChars&&Buffer.byteLength(text)<=maxBytes;
type Group=Principal&{id:string;channel:Inbound['channel'];installation:string;thread:string;text:string;parts:number;firstAt:number;dueAt:number};
export class MockFragmentRows {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  constructor(db:DatabaseSync,now:()=>number){this.db=db;this.now=now;}
  contains(who:Principal,event:Inbound){
    return Boolean(this.db.prepare(`SELECT 1 FROM mock_fragment_parts WHERE ${source}`)
      .get(who.tenant,event.channel,event.installation,event.thread,event.messageId));
  }
  buffer(who:Principal,event:Inbound){
    if(!fits(event.text)||event.messageId.startsWith(MockFragmentPrefix)||!['slack','feishu'].includes(event.channel))
      throw new Conflict('模拟片段格式或长度无效');
    const key=[who.tenant,event.channel,event.installation,event.thread,event.messageId] as const;
    const digest=createHash('sha256').update(JSON.stringify([who.actor,event.text])).digest('hex');
    const old=this.db.prepare(`SELECT p.digest,g.id,g.due_at,g.task_id FROM mock_fragment_parts p
      JOIN mock_fragment_groups g ON g.id=p.group_id
      WHERE p.tenant=? AND p.channel=? AND p.installation=? AND p.thread=? AND p.message_id=?`).get(...key);
    if(old){
      if(old.digest!==digest)throw new Conflict('片段标识已用于不同内容');
      return {groupId:String(old.id),dueAt:Number(old.due_at),taskId:old.task_id?String(old.task_id):null,duplicate:true};
    }
    if(this.db.prepare(`SELECT 1 FROM tasks WHERE ${source}`).get(...key))throw new Conflict('此消息已直连接单');
    const limits=this.db.prepare(`SELECT COUNT(*) AS n FROM mock_fragment_parts p
      JOIN mock_fragment_groups g ON g.id=p.group_id WHERE g.tenant=? AND g.actor=?`).get(who.tenant,who.actor);
    if(Number(limits?.n)>=256)throw new Conflict('模拟片段已达上限');
    const now=this.now(),scope=[who.tenant,who.actor,event.channel,event.installation,event.thread] as const;
    const group=this.db.prepare(`SELECT id,text,parts,first_at AS firstAt FROM mock_fragment_groups
      WHERE tenant=? AND actor=? AND channel=? AND installation=? AND thread=? AND task_id IS NULL AND first_at<=? AND due_at>?
      ORDER BY first_at DESC,id LIMIT 1`).get(...scope,now,now) as unknown as Group|undefined;
    const joined=group?group.text+'\n'+event.text:event.text;
    let id:string,dueAt:number;
    if(group&&group.parts<maxParts&&fits(joined)){
      id=group.id;dueAt=messageWindowDueAt(group.firstAt,now);
      this.db.prepare('UPDATE mock_fragment_groups SET text=?,parts=parts+1,due_at=? WHERE id=?').run(joined,dueAt,id);
    }else{
      if(group)this.db.prepare('UPDATE mock_fragment_groups SET due_at=? WHERE id=?').run(now,group.id);
      id=randomUUID();dueAt=messageWindowDueAt(now,now);
      this.db.prepare(`INSERT INTO mock_fragment_groups VALUES(?,?,?,?,?,?,?,1,?,?,NULL)`)
        .run(id,...scope,event.text,now,dueAt);
    }
    this.db.prepare('INSERT INTO mock_fragment_parts VALUES(?,?,?,?,?,?,?)').run(...key,digest,id);
    return {groupId:id,dueAt,taskId:null,duplicate:false};
  }
  flush(admit:(who:Principal,event:Inbound)=>string){
    const rows=this.db.prepare(`SELECT id,tenant,actor,channel,installation,thread,text
      FROM mock_fragment_groups WHERE task_id IS NULL AND due_at<=? ORDER BY due_at,id LIMIT 20`).all(this.now()) as unknown as Group[];
    for(const row of rows){
      const taskId=admit({tenant:row.tenant,actor:row.actor},{channel:row.channel,installation:row.installation,
        thread:row.thread,messageId:MockFragmentPrefix+row.id,text:row.text});
      // Marking the group and admitting its task share one commit.
      this.db.prepare("UPDATE mock_fragment_groups SET task_id=?,text='' WHERE id=?").run(taskId,row.id);
    }
    return rows.length;
  }
}

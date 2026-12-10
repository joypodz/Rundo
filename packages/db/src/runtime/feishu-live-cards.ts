import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import type {Principal,RunState} from '@rundo/protocol';
import type {RuntimePostgres} from './postgres.ts';
import type {IntakeReceipt} from './intake-receipts.ts';

type Maybe<T>=T|Promise<T>;
export const liveCardInterval=400;
export type LiveCardClaim={id:string;installation:string;thread:string;child:string;binding:string;version:number;longResult?:true;target:Exclude<RunState,'queued'>};
export type LiveCards={
  bind(who:Principal,receipt:IntakeReceipt,child:string,binding:string,now:number):Maybe<void>;
  take(who:Principal,installation:string,binding:string,now:number):Maybe<LiveCardClaim|undefined>;
  result(who:Principal,id:string,installation:string,binding:string):Maybe<string|undefined>;
  settle(who:Principal,card:LiveCardClaim,confirmed:boolean,now:number):Maybe<void>;
};
type Prefix='runtime_'|'rundo_runtime_';
export const liveCardsMigration=(p:Prefix)=>`
  CREATE TABLE IF NOT EXISTS ${p}feishu_live_cards(
    id text PRIMARY KEY REFERENCES ${p}tasks(id) ON DELETE CASCADE,
    installation text NOT NULL, thread text NOT NULL, child text NOT NULL, binding text NOT NULL,
    phase text NOT NULL CHECK(phase IN ('ready','reserved','review','done')),
    shown text NOT NULL, target text NOT NULL, not_before bigint NOT NULL, version integer NOT NULL DEFAULT 0, UNIQUE(binding,child)
  );
  CREATE INDEX IF NOT EXISTS ${p}feishu_update_due ON ${p}feishu_live_cards(binding,not_before,id) WHERE phase='ready';
`;
type Rows=(sql:string,params:(string|number)[])=>Promise<Record<string,unknown>[]>;
function liveCards(p:Prefix,rows:Rows):LiveCards{
  const t=p+'tasks',c=p+'feishu_live_cards',n=p+'intake_receipts';
  async function retained(who:Principal,id:string,installation:string,binding:string,phase:'done'|'reserved'){
    // Reuse only the same visible frames the owner can already read, for the currently attached run.
    // Never substitute task text, provider diagnostics, tool arguments, or another run's output.
    const frames=await rows(`SELECT o.body FROM ${t} t JOIN ${c} c ON c.id=t.id
      JOIN ${p}output o ON o.task_id=t.id AND o.external_id=t.external_id
      WHERE t.id=$1 AND t.tenant=$2 AND t.actor=$3 AND t.channel='feishu' AND t.installation=$4
      AND c.installation=t.installation AND c.thread=t.thread AND c.binding=$5
      AND c.phase=$6 AND c.target=t.state AND t.state IN ('succeeded','failed','cancelled')
      ORDER BY o.seq LIMIT 129`,[id,who.tenant,who.actor,installation,binding,phase]);
    if(frames.length>128||frames.some(frame=>typeof frame.body!=='string'))return;
    const text=frames.map(frame=>frame.body as string).join('');
    if(Buffer.byteLength(text,'utf8')>32_000)return;
    // String iteration counts Unicode code points, rather than UTF-16 halves or UTF-8 bytes.
    let count=0;for(const _ of text)if(++count>4000)return text;
  }
  return {
    result:(who,id,installation,binding)=>retained(who,id,installation,binding,'done'),
    async bind(who,r,child,binding,now){
      const [,root]=/^[-\w]{2,100}:(om_[-\w]{2,96})$/.exec(r.thread)??[];
      if(!root||r.channel!=='feishu'||r.tenant!==who.tenant||!/^om_[-\w]{2,96}$/.test(child)||child===root||
        !/^[0-9a-f]{64}$/.test(binding))return;
      // Only an already-confirmed intake card can be edited. Never grant the same card to two tasks.
      await rows(`INSERT INTO ${c}(id,installation,thread,child,binding,phase,shown,target,not_before)
        SELECT t.id,t.installation,t.thread,$1,$2,'ready','queued','queued',$3 FROM ${t} t
        JOIN ${n} n ON n.task_id=t.id WHERE t.tenant=$4 AND t.actor=$5 AND t.id=$6 AND t.channel='feishu'
        AND t.installation=$7 AND t.thread=$8 AND n.state='sent' ON CONFLICT DO NOTHING`,
        [child,binding,now+liveCardInterval,who.tenant,who.actor,r.id,r.installation,r.thread]);
    },
    async take(who,installation,binding,now){
      // Sample the authoritative state at dispatch, not the first event in the throttle window.
      // Reserve before contacting the provider; a crash or timeout cannot replay an ambiguous edit.
      const found=await rows(`WITH candidate AS MATERIALIZED (
        SELECT c.id,t.state FROM ${c} c JOIN ${t} t ON t.id=c.id
        WHERE t.tenant=$1 AND t.actor=$2 AND t.channel='feishu' AND t.installation=c.installation
        AND t.thread=c.thread AND c.installation=$3 AND c.binding=$4 AND c.phase='ready'
        AND c.not_before<=$5 AND t.state NOT IN ('queued',c.shown)
        ORDER BY c.not_before,c.id LIMIT 1 ${p==='rundo_runtime_'?'FOR UPDATE OF c SKIP LOCKED':''}
      ) UPDATE ${c} SET phase='reserved',version=version+1,target=(SELECT state FROM candidate)
        WHERE id=(SELECT id FROM candidate) AND phase='ready' RETURNING id,installation,thread,child,binding,version,target`,
        [who.tenant,who.actor,installation,binding,now]);
      const claim=found[0] as LiveCardClaim|undefined;
      if(claim&&['succeeded','failed','cancelled'].includes(claim.target)&&
        await retained(who,claim.id,installation,binding,'reserved'))return {...claim,longResult:true};
      return claim;
    },
    async settle(who,r,confirmed,now){
      const phase=!confirmed?'review':['succeeded','failed','cancelled'].includes(r.target)?'done':'ready';
      await rows(`UPDATE ${c} SET phase=$1,shown=CASE WHEN $1='review' THEN shown ELSE target END,not_before=$2 WHERE id=$3 AND child=$4 AND binding=$5
        AND installation=$6 AND thread=$7 AND target=$8 AND version=$14 AND phase='reserved'
        AND EXISTS(SELECT 1 FROM ${t} WHERE id=$9 AND tenant=$10 AND actor=$11 AND channel='feishu'
        AND installation=$12 AND thread=$13)`,[phase,now+liveCardInterval,r.id,r.child,r.binding,r.installation,
        r.thread,r.target,r.id,who.tenant,who.actor,r.installation,r.thread,r.version]);
    },
  };
}
export const sqliteLiveCards=(db:DatabaseSync)=>liveCards('runtime_',async(sql,params)=>{
  const args:SQLInputValue[]=[];
  const statement=db.prepare(sql.replace(/\$(\d+)/g,(_,n:string)=>{args.push(params[Number(n)-1]!);return '?';}));
  return statement.all(...args);
});
export const postgresLiveCards=(db:RuntimePostgres)=>liveCards('rundo_runtime_',async(sql,params)=>(await db.query(sql,params)).rows);

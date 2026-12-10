import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteRuntimeFollowups} from '../../packages/db/src/runtime/followups.ts';

it('freezes the cap per owned handle and never converts expired or uncertain prompts to confirmed usage',()=>{
  const db=new DatabaseSync(':memory:'),who={actor:'owner',tenant:'fixture'},other={...who,tenant:'another'};
  let tick=100;
  try{
    const clock=()=>tick,ledger=new SqliteRuntimeLedger(db,clock),s=new SqliteRuntimeFollowups(db,ledger,clock);
    const t=ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:'cap-test',text:'source'},'local-acp').task;
    const run='owner-bound-handle',approval=t.approval!;
    expect(()=>s.pinLimit(who,t.id,run,1)).toThrow();
    ledger.decideApproval(who,t.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});ledger.begin(who,t.id);
    expect(()=>s.pinLimit(other,t.id,run,1)).toThrow();
    expect(()=>s.pinLimit(who,t.id,run,-1)).toThrow();
    s.pinLimit(who,t.id,run,1);s.pinLimit(who,t.id,run,1);
    expect(()=>s.pinLimit(who,t.id,run,2)).toThrow();
    expect(()=>s.pinLimit(who,t.id,'wrong',1)).toThrow();
    ledger.attach(who,t.id,run);expect(()=>s.pinLimit(who,t.id,run,1)).toThrow();
    expect(s.limit(other,t.id)).toBeUndefined();
    const approve=(key:string)=>{
      const {item}=s.offer(who,t.id,{requestId:key,mode:'queue',text:key})!;
      s.decide(who,t.id,item.id,item.digest,true);return item;
    };
    const expired=approve('expires-after-claim');
    expect(s.claim(who,t.id,run)?.id).toEqual(expired.id);
    tick+=30_000;
    expect(s.beforeSend(who,t.id,run,expired.id)).toBe('expired');
    expect(s.limit(who,t.id)).toEqual({maximum:1,confirmed:0,uncertain:false});
    const lost=approve('unknown-receipt');
    expect(s.claim(who,t.id,run)?.id).toBe(lost.id);
    expect(s.beforeSend(who,t.id,run,lost.id)).toBe('valid');
    s.settle(who,t.id,run,lost.id);approve('still-approved');
    const reopened=new SqliteRuntimeFollowups(db,ledger,clock);
    expect(reopened.limit(who,t.id)).toEqual({maximum:1,confirmed:0,uncertain:true});
    expect(reopened.claim(who,t.id,run)).toBeUndefined();
    expect(reopened.settle(who,t.id,run,lost.id,'guessed')).toBe(false);
    tick+=30_000;
    expect(reopened.list(who,t.id)?.map(row=>row.state)).toEqual(['expired','uncertain','expired']);
    expect(reopened.limit(who,t.id)).toEqual({maximum:1,confirmed:0,uncertain:true});
  }finally{db.close();}
});

import {createHash,randomUUID} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {directoryLab,localOwner as owner} from '../helpers/runtime-proof/directory.ts';
import {sqliteReplyReviews} from '../../packages/db/src/runtime/reply-reviews.ts';

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
it.each(['primary','named','selected'])('records an opinion of the exact displayed %s reply with no permission to relaunch',async kind=>{
  const lab=await directoryLab();
  let s=await lab.start();
  try{
    const {id,revision}=(await s.get('/features')).operatorSettings.agentDirectory.items[0];
    const agentChoice=kind==='primary'?undefined:{id,revision};
    const ticket=kind==='selected'?(await (await s.call('/acp-options',{agentChoice})).json()).catalogId:undefined;
    const acpChoice=ticket?{catalogId:ticket,model:{configId:'engine',value:'fixture/b'}}:undefined;
    const input={messageId:randomUUID(),text:'synthetic',agentChoice,acpChoice};
    const {task}=await (await s.call('',input)).json(),path='/'+task.id;
    const output=()=>s.get(path+'/output?after=0&review=1');
    const decide=(body:unknown,headers?:Record<string,string>)=>s.call(path+'/reply-review',body,headers);
    expect((await output()).review).toBeUndefined();
    expect((await s.approve(task.id)).status).toBe(200);
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get(path)).task.state).toBe('succeeded');
    },{timeout:5000});
    const reply=await output();
    expect(reply.review).toEqual({target:expect.stringMatching(/^[0-9a-f]{64}$/),through:1,revision:0,opinion:'unreviewed'});
    expect((await s.get(path+'/output')).review).toBeUndefined();
    const choice={...reply.review,opinion:'accepted',textDigest:digest('fixture selection accepted')};
    expect((await decide(choice,{origin:'https://unrelated.invalid'})).status).toBe(403);
    expect((await decide(choice,{authorization:'Bearer rundo-owner-'+'0'.repeat(64)})).status).toBe(401);
    expect((await decide({...choice,launch:true})).status).toBe(400);
    for(const mismatch of [{target:'a'.repeat(64)},{textDigest:digest('partial')},{through:2},{revision:9}])
      expect((await decide({...choice,...mismatch})).status).toBe(409);
    expect((await decide(choice)).status).toBe(200);
    expect((await decide(choice)).status).toBe(200);
    expect((await decide({...choice,opinion:'needs_changes'})).status).toBe(409);
    const revisited=await output();
    expect(revisited.review).toMatchObject({revision:1,opinion:'accepted'});
    expect((await decide({...choice,opinion:'needs_changes',revision:1})).status).toBe(200);
    await s.close();s=await lab.start();
    expect((await output()).review).toMatchObject({revision:2,opinion:'needs_changes'});
    expect((await decide(choice)).status).toBe(409);
    expect((await decide({...choice,revision:2,opinion:'unreviewed'})).status).toBe(200);
    const stored=lab.db.prepare('SELECT * FROM runtime_reply_reviews ORDER BY revision').all();
    expect(stored).toHaveLength(3);
    expect(JSON.stringify(stored)).not.toContain('fixture selection accepted');
    expect((await s.get(path)).task.state).toBe('succeeded');
    await s.runtime.pump();
    expect([...(await lab.primary()),...(await lab.other())].filter(i=>i.method==='session/prompt')).toHaveLength(1);
    const scope={...owner,...s.host.selectedEnrollment};
    expect(await sqliteReplyReviews(lab.db,scope)({...owner,actor:'unrelated'},task.id)).toBeUndefined();
    expect(await sqliteReplyReviews(lab.db,{...scope,workspace:'different'})(owner,task.id)).toBeUndefined();
    expect(await sqliteReplyReviews(lab.db,{...scope,configurationRevision:'a'.repeat(64)})(owner,task.id)).toBeUndefined();
    lab.db.prepare("UPDATE runtime_output SET body='changed',size=7 WHERE task_id=?").run(task.id);
    expect((await output()).review).toBeUndefined();
    expect((await decide({...choice,revision:3})).status).toBe(409);
  }finally{await s.close();await lab.close();}
},10000);

import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';

test('Web Channel browser controller drives real Mock API approval, success, rejection and cancellation',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const who={tenant:'web-fixture',actor:'owner'},token='web-fixture-token';
  const driver=new MockDriver(),plane=new ControlPlane(db,driver,'mock',()=>60_000);
  const app=makeApp(plane,req=>req.headers.get('authorization')==='Bearer '+token?who:undefined);
  const page=await app.request('/web');
  assert.equal(page.status,200);
  assert.match(await page.text(),/\/web\.js/);
  assert.match(page.headers.get('content-security-policy')!,/connect-src 'self'/);
  assert.equal(page.headers.get('cache-control'),'no-store');
  assert.equal((await app.request('/v1/tasks',{method:'POST'})).status,401);
  const script=await (await app.request('/web.js')).text();
  type Handler=(event:{preventDefault():void})=>void|Promise<void>;
  const elements=new Map<string,{value:string;textContent:string;disabled:boolean;actions:Map<string,Handler>}>();
  const element=(name:string)=>{
    let el=elements.get(name);
    if(!el){el={value:'',textContent:'',disabled:false,actions:new Map()};elements.set(name,el);}
    return {...el,addEventListener:(type:string,h:Handler)=>el!.actions.set(type,h),
      get value(){return el!.value;},set value(v){el!.value=v;},
      get textContent(){return el!.textContent;},set textContent(v){el!.textContent=v;},
      get disabled(){return el!.disabled;},set disabled(v){el!.disabled=v;},
    };
  };
  const sent:string[]=[];let loseNext=false;
  vm.runInNewContext(script,{
    document:{getElementById:element},window:{addEventListener:()=>{}},crypto,
    AbortController,setTimeout,clearTimeout,
    fetch:async(url:string,config:RequestInit)=>{
      assert.ok(url.startsWith('/v1/tasks'));assert.ok(!url.includes(token));
      assert.equal(config.redirect,'error');assert.equal(config.credentials,'omit');
      const response=await app.request(url,config);
      if(url==='/v1/tasks'&&config.method==='POST'){
        sent.push(JSON.parse(String(config.body)).messageId);
        if(loseNext){loseNext=false;throw Error('lost after commit');}
      }
      return response;
    },
  });
  async function fire(name:string,event='click'){
    const action=element(name).actions.get(event);
    assert.ok(action,name);
    await action({preventDefault(){}});
  }
  const details=()=>JSON.parse(element('web-output').textContent);
  assert.equal(element('send').disabled,true);
  element('web-token').value=token;
  await fire('unlock-form','submit');
  assert.equal(element('web-token').value,'');
  const submit=async(text:string)=>{
    element('web-prompt').value=text;
    await fire('submit-form','submit');
    return details();
  };
  loseNext=true;
  element('web-prompt').value='synthetic prompt';
  await fire('submit-form','submit');
  assert.match(element('web-status').textContent,/没有取得确认/);
  const first=await submit('synthetic prompt');
  assert.equal(sent[0],sent[1]);
  assert.equal(first.approval,'pending');
  assert.equal(first.state,'queued');
  assert.equal(element('approve').disabled,false);
  assert.doesNotMatch(element('web-output').textContent,/synthetic prompt|web-fixture-token|actionDigest/);
  await plane.tick(who,first.id);
  assert.equal(driver.starts,0);
  await fire('approve');
  assert.equal(details().approval,'approved');
  const running=await plane.tick(who,first.id);
  assert.equal(running?.state,'running');
  driver.finish(running!.externalId!);
  await plane.tick(who,first.id);
  await fire('wait');
  assert.equal(details().state,'succeeded');
  assert.match(element('web-status').textContent,/已结束/);
  assert.equal(element('cancel').disabled,true);
  const rejected=await submit('reject synthetic');
  await fire('reject');
  assert.equal(details().id,rejected.id);
  assert.equal(details().approval,'rejected');
  assert.equal(details().state,'cancelled');
  const cancelled=await submit('cancel synthetic');
  await fire('cancel');
  assert.equal(details().id,cancelled.id);
  assert.equal(details().state,'cancelled');
  await fire('lock');
  assert.equal(element('send').disabled,true);
  assert.equal(element('web-output').textContent,'');
  assert.equal(element('web-id').value,'');
});

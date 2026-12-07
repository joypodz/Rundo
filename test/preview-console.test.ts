import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import vm from 'node:vm';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';

test('console shell sends no secret and keeps the task API behind bearer authorization',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const who={tenant:'test',actor:'owner'},token='test-private-token';
  const plane=new ControlPlane(db,new MockDriver(),'mock');
  const {task}=plane.receive(who,{channel:'web',installation:'test',thread:'test',messageId:'test',text:'test-private-prompt'});
  const app=makeApp(plane,req=>req.headers.get('authorization')==='Bearer '+token?who:undefined);
  const page=await app.request('/console');
  assert.equal(page.status,200);
  assert.match(page.headers.get('Content-Security-Policy')!,/frame-ancestors 'none'/);
  assert.equal(page.headers.get('Cache-Control'),'no-store');
  assert.doesNotMatch(await page.text(),/test-private/);
  const route='/v1/tasks/'+task.id+'/tree';
  assert.equal((await app.request(route)).status,401);
  const response=await app.request(route,{headers:{authorization:'Bearer '+token}});
  assert.equal(response.status,200);
  assert.doesNotMatch(await response.text(),/test-private/);
});

test('console controller clears its input and renders only permitted metadata',async()=>{
  const {previewScript}=await import('../apps/server/src/console.ts');
  const id=randomUUID(),token='local-test-secret';
  const forTask={value:id},forToken={value:token},result={textContent:''},output={textContent:''};
  let submit!: (event:{preventDefault:()=>void})=>Promise<void>;
  const form={addEventListener:(type:string,run:typeof submit)=>{assert.equal(type,'submit');submit=run;}};
  let count=0;
  vm.runInNewContext(previewScript,{
    document:{getElementById:(name:string)=>({viewer:form,task:forTask,token:forToken,result,output})[name as 'viewer']},
    AbortController,setTimeout,clearTimeout,
    fetch:async(path:string,options:{headers:{authorization:string};redirect:string})=>{
      count++;
      assert.equal(options.headers.authorization,'Bearer '+token);
      assert.equal(options.redirect,'error');
      assert.ok(path.startsWith('/v1/tasks/'+id+'/'));
      assert.ok(!path.includes(token));
      return {ok:true,json:async()=>path.endsWith('/tree')?
        {nodes:[{id,depth:0,state:'queued',prompt:'private task text'}]}:
        {events:[{seq:1,kind:'state',state:'queued',log:'private task text'}]}};
    },
  });
  await submit({preventDefault:()=>{}});
  assert.equal(count,2);
  assert.equal(forToken.value,'');
  assert.match(output.textContent,/queued/);
  assert.doesNotMatch(output.textContent,/private task text|local-test-secret/);
});

import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import test from 'node:test';

const use=createRequire(import.meta.url);
const {decodeDiff,diffHtml}=use('../../helpers/vscode-preview/diff-preview.cjs');
const {fetchDiffOptions,fetchDiff}=use('../../helpers/vscode-preview/preview.cjs');

test('VS Code diff review reads only an authenticated local artifact reference and never renders raw HTML',async t=>{
  const task=randomUUID(),id=randomUUID(),address='artifact://'+id,token=randomBytes(32).toString('hex');
  const text='+<script>synthetic test</script>';
  const metadata={v:1,kind:'artifact_preview',name:'change.diff',text,truncated:true,originalBytes:6000,fullRef:address};
  const calls:string[]=[];
  const server=createServer((req,res)=>{
    calls.push(req.url??'');
    assert.equal(req.headers.authorization,'Bearer '+token);
    assert.equal(req.method,'GET');
    if(req.url==='/v1/tasks/'+task+'/artifacts')return res.end(JSON.stringify({artifacts:[
      {ref:address,name:'change.diff',bytes:6000},{ref:'artifact://'+randomUUID(),name:'note.txt',bytes:2},
    ]}));
    if(req.url==='/v1/artifacts/'+id+'/preview')return res.end(JSON.stringify({...metadata,hidden:'not shown'}));
    return res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const port=(server.address() as {port:number}).port;
  assert.deepEqual(await fetchDiffOptions(task,token,port),[{ref:address,label:'change.diff',description:'6000 bytes'}]);
  const view=await fetchDiff(address,token,port);
  assert.deepEqual(view,{name:'change.diff',text,truncated:true,originalBytes:6000});
  const html=diffHtml(view);
  assert.match(html,/truncated/);assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>|not shown|file:\/\//);
  await assert.rejects(fetchDiff('https://outside.invalid/artifact',token,port));
  assert.throws(()=>decodeDiff({...metadata,fullRef:'artifact://'+randomUUID()},address));
  assert.deepEqual(calls,['/v1/tasks/'+task+'/artifacts','/v1/artifacts/'+id+'/preview']);
});

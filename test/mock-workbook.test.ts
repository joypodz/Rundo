import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {crc32,deflateRawSync} from 'node:zlib';
import vm from 'node:vm';
import {previewWorkbook} from '../tests/helpers/server/legacy-preview/mock-workbook.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {webWorkbookScript} from '../apps/web/src/web-workbook.ts';

const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const parts:Record<string,string>={
  '[Content_Types].xml':'<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  'xl/workbook.xml':'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook><sheets><sheet name="Hidden" state="hidden" r:id="hidden"/><sheet name="R&amp;D &gt; 0" r:id="page"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="hidden" Target="worksheets/hidden.xml" Type="'+office+'worksheet"/><Relationship Id="page" Target="/xl/worksheets/sheet1.xml" Type="'+office+'worksheet"/><Relationship Id="labels" Target="sharedStrings.xml" Type="'+office+'sharedStrings"/></Relationships>',
  'xl/sharedStrings.xml':'<sst><si><r><t>共享</t></r><r><t>文本</t></r></si></sst>',
  'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>&lt;svg&gt; &amp; &#x4E2D;</t></is></c><c r="D1"><f>PRIVATE_FORMULA</f><v>PRIVATE_CACHE</v></c><c r="E1"><v>42</v></c><c r="Q1"><v>omit</v></c></row><row r="55"><c r="A55"><v>omit</v></c></row></sheetData></worksheet>',
};
function zip(rows=Object.entries(parts),badSize?:string){
  const locals:Buffer[]=[],catalog:Buffer[]=[];
  let offset=0;
  for(const [i,[label,value]] of rows.entries()){
    const name=Buffer.from(label),plain=Buffer.from(value),method=i%2?8:0,data=method?deflateRawSync(plain):plain;
    const size=label===badSize?1:plain.length;
    const l=Buffer.alloc(30),c=Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(method,8);
    l.writeUInt32LE(crc32(plain),14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(size,22);l.writeUInt16LE(name.length,26);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(method,10);
    c.writeUInt32LE(crc32(plain),16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(size,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
    locals.push(l,name,data);catalog.push(c,name);offset+=l.length+name.length+data.length;
  }
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);
  end.writeUInt32LE(catalog.reduce((n,b)=>n+b.length,0),12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,...catalog,end]);
}
const shape={mockOnly:true,workbookSaved:false,formulasEvaluated:false,sheet:'R&D > 0',truncated:true,rows:[
  {row:1,cells:[{column:'A',value:'共享文本',formula:false},{column:'C',value:'<svg> & 中',formula:false},
    {column:'D',value:null,formula:true},{column:'E',value:'42',formula:false}]},
]};
test('bounded XLSX preview follows only the first visible internal sheet, with inert cell values',()=>{
  assert.deepEqual(previewWorkbook(zip()),shape);
  assert.doesNotMatch(JSON.stringify(previewWorkbook(zip())),/PRIVATE_FORMULA|PRIVATE_CACHE|Hidden|omit/);
  const replace=(name:string,value:string)=>Object.entries({...parts,[name]:value});
  for(const malformed of [
    Buffer.concat([Buffer.from('prefix'),zip()]),
    zip([...Object.entries(parts),['../bad.xml','<bad/>']]),
    zip([...Object.entries(parts),['xl/vbaProject.bin','fixture']]),
    zip([...Object.entries(parts),['xl/workbook.xml','<workbook/>']]),
    zip(Object.entries(parts),'xl/workbook.xml'),
    zip(replace('xl/workbook.xml','<!DOCTYPE workbook SYSTEM "file:///fixture"><workbook/>')),
    zip(replace('xl/worksheets/sheet1.xml','<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>99</v></c></row></sheetData></worksheet>')),
    zip(replace('xl/_rels/workbook.xml.rels',parts['xl/_rels/workbook.xml.rels']!.replace('Target="/xl/worksheets/sheet1.xml"','TargetMode="External" Target="https://example.invalid/fixture"'))),
  ])assert.throws(()=>previewWorkbook(malformed));
});
test('workbook loopback requires authentication and never creates a task, artifact or driver action',async t=>{
  const ledger=new Ledger(':memory:'),driver=new MockDriver(),who={tenant:'fixture',actor:'owner'};
  t.after(()=>ledger.close());
  const app=makeApp(new ControlPlane(ledger,driver,'preview-mock'),req=>req.headers.get('authorization')==='Bearer fixture'?who:undefined);
  const upload=(bytes:Buffer,headers:HeadersInit)=>app.request('/v1/mock/workbook-preview',{
    method:'POST',body:new Uint8Array(bytes),headers,
  });
  const headers={authorization:'Bearer fixture','content-type':'application/octet-stream'};
  assert.equal((await upload(zip(),{})).status,401);
  assert.equal((await upload(zip(),{...headers,'content-encoding':'gzip'})).status,415);
  assert.equal((await upload(Buffer.alloc(32769),headers)).status,413);
  const response=await upload(zip(),headers);
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),shape);
  assert.deepEqual(ledger.webInbox(who),[]);assert.equal(driver.starts,0);
});
test('Private workbook notes require the original task, exact workbook and visible nonformula cell',async t=>{
  const ledger=new Ledger(':memory:'),driver=new MockDriver(),who={tenant:'fixture',actor:'owner'};
  t.after(()=>ledger.close());
  const auth=(req:Request)=>{const actor=req.headers.get('authorization');return actor?{tenant:'fixture',actor}:undefined;};
  const app=()=>makeApp(new ControlPlane(ledger,driver,'preview-mock'),auth);
  const seed=(external=false)=>ledger.receive(who,{channel:'web',installation:'preview',thread:'web-console',messageId:randomUUID(),text:'fixture'},
    'preview-mock',undefined,external).task.id;
  const id=seed(),other=seed(),external=seed(true),first=app();
  const base=(task:string)=>'/v1/mock/workbooks/'+task;
  const upload=(api=first,task=id,file=zip(),actor='owner')=>api.request(base(task)+'/preview',{
    method:'POST',body:new Uint8Array(file),headers:{authorization:actor,'content-type':'application/octet-stream'},
  });
  const post=(api:typeof first,task:string,suffix:string,value:object,actor='owner')=>api.request(base(task)+suffix,{
    method:'POST',body:JSON.stringify(value),headers:{authorization:actor,'content-type':'application/json'},
  });
  assert.equal((await upload(first,id,zip(),'')).status,401);
  assert.equal((await upload(first,id,zip(),'stranger')).status,404);
  assert.equal((await upload(first,external)).status,404);
  const preview=await (await upload()).json() as {previewId:string};
  const requestId=randomUUID(),note={previewId:preview.previewId,requestId,cell:'A1',note:'fixture annotation'};
  assert.equal((await post(first,other,'/notes',note)).status,404);
  assert.equal((await post(first,id,'/notes',note,'stranger')).status,404);
  for(const cell of ['B1','D1','Q1','A55'])assert.equal((await post(first,id,'/notes',{...note,cell})).status,400);
  assert.equal((await post(first,id,'/notes',note)).status,201);
  assert.equal((await post(first,id,'/notes',note)).status,200);
  assert.equal((await post(first,id,'/notes',{...note,note:'different'})).status,409);
  const second=app();
  assert.equal((await post(second,id,'/notes/read',{previewId:preview.previewId})).status,404);
  const original=await (await upload(second)).json() as {previewId:string};
  assert.deepEqual(await (await post(second,id,'/notes/read',{previewId:original.previewId})).json(),{notes:[{cell:'A1',note:note.note}]});
  const modified=zip(Object.entries({...parts,'xl/sharedStrings.xml':'<sst><si><t>changed fixture</t></si></sst>'}));
  const changed=await (await upload(second,id,modified)).json() as {previewId:string};
  assert.deepEqual(await (await post(second,id,'/notes/read',{previewId:changed.previewId})).json(),{notes:[]});
  assert.deepEqual(ledger.mockArtifacts(who,id),[]);assert.equal(driver.starts,0);
});
test('workbook view creates only literal DOM text and refuses fabricated formula output',()=>{
  type Node={tag:string;textContent:string;children:Node[];append(node:Node):void;setAttribute(key:string,value:string):void;addEventListener(key:string,f:unknown):void};
  const elements=new Map<string,Node>();
  const node=(tag:string):Node=>({tag,textContent:'',children:[],append(el){this.children.push(el);},
    setAttribute(){},addEventListener(){}});
  const by=(name:string)=>{if(!elements.has(name))elements.set(name,node(name));return elements.get(name)!;};
  const render=vm.runInNewContext(webWorkbookScript+'\nrenderWorkbook',{by,document:{createElement:node}}) as (value:unknown)=>void;
  render(shape);
  const tree=by('workbook-cells');
  assert.deepEqual(tree.children[0]!.children[0]!.children[0]!.children.slice(1,6).map(td=>td.textContent),
    ['共享文本','','<svg> & 中','（公式未计算）','42']);
  assert.throws(()=>render({...shape,rows:[{row:1,cells:[{column:'D',value:'fabricated',formula:true}]}]}));
});

test('Web workbook uses authenticated previews with optional PostgreSQL note capabilities',async()=>{
  const {mockWorkbookRoutes}=await import('../tests/helpers/server/legacy-preview/mock-workbook-routes.ts');
  const {mockWorkbookNoteRoutes}=await import('../tests/helpers/server/legacy-preview/mock-workbook-notes.ts');
  const id=randomUUID();
  let noteCapability=false;
  const noteRoutes=mockWorkbookNoteRoutes(()=>({tenant:'test',actor:'owner'}),{
    async mayAnnotateMockWorkbook(_owner,task){return task===id;},
    async mockWorkbookNotes(){return [];},
    async writeMockWorkbookNote(){assert.fail('Preview must not save any notes');},
  });
  const payload=new Uint8Array(zip()),file={name:'sample.xlsx',size:payload.length,arrayBuffer:async()=>payload.buffer};
  type Handler=(event:{preventDefault():void})=>void|Promise<string>;
  const events=new Map<string,Handler>();
  const cells:{textContent:string;entries:unknown[];append(value:unknown):void}={
    textContent:'',entries:[],append(value){this.entries.push(value);},
  };
  const elements=new Map<string,unknown>([['workbook-cells',cells]]);
  const by=(name:string)=>{
    if(!elements.has(name))elements.set(name,{textContent:'',append(){},files:name==='workbook-file'?[file]:undefined,
      addEventListener(event:string,handler:Handler){events.set(name+':'+event,handler);}});
    return elements.get(name);
  };
  const node=()=>({textContent:'',append(){},setAttribute(){}});
  const run=new AbortController(),requests:string[]=[];
  vm.runInNewContext(webWorkbookScript,{
    by,document:{createElement:node},chosenTask:()=>id,token:'fixture-token',uuid:/^[a-f0-9-]{36}$/,
    operation:run,act:(work:(run:AbortController)=>Promise<string>)=>work(run),
    request:async(_run:AbortController,url:string)=>{
      requests.push(url);return {mode:'mock-only',storage:'postgres',driver:{id:'preview-mock'},realProviders:false,local:{workbookNotes:noteCapability}};
    },
    fetch:(url:string,request:RequestInit)=>{
      requests.push(url);
      assert.equal(new Headers(request.headers).get('authorization'),'Bearer fixture-token');
      assert.equal(request.redirect,'error');assert.equal(request.credentials,'omit');
      return (url.startsWith('/v1/mock/workbooks/')?noteRoutes:mockWorkbookRoutes()).request(url,request);
    },
  });
  const outcome=await events.get('workbook-form:submit')!({preventDefault(){}});
  assert.match(outcome!,/没有保存或发送给 Agent/);
  assert.deepEqual(requests,['/v1/mock/capabilities','/v1/mock/workbook-preview']);
  assert.equal(cells.entries.length,1);
  const trigger=()=>events.get('workbook-note-preview:click')!({preventDefault(){}});
  assert.match((await trigger())!,/只支持 XLSX 只读预览/);
  assert.equal(requests.at(-1),'/v1/mock/capabilities');
  noteCapability=true;
  assert.match((await trigger())!,/没有保存或发送给 Agent/);
  assert.equal(requests.at(-1),'/v1/mock/workbooks/'+id+'/preview');
});

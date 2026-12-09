import {previewControlPlane} from '../../helpers/server/preview-control-plane.ts';
import type {ScheduleListProps} from '../../helpers/web/schedule/list-view.ts';
import type {ObserveProposalProps} from '../../helpers/web/schedule/observe-proposal-view.ts';
import type {PairInventoryProps} from '../../helpers/web/routing/pair-inventory-view.ts';
import type {CatalogViewProps} from '../../helpers/web/agent/catalog-view.ts';
import type {WorkspaceAliasViewProps} from '../../helpers/web/workspace/alias-view.ts';
import type {BudgetPreferenceProps} from '../../helpers/web/settings/budget-preference-view.ts';
import type {ActionLimitViewProps,WatchdogViewProps} from '../../helpers/web/settings/run-guard-views.ts';
import type {DepthPreferenceProps,TemplatePreferenceProps} from '../../helpers/web/plan/preference-views.ts';
import type {ApprovalPreferenceProps} from '../../helpers/web/settings/approval-preference-view.ts';
import type {ComposerPreferenceProps} from '../../helpers/web/composer/preference-view.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sampleWorkbook} from '../../../scripts/sample-workbook.ts';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createMockHostedLeases} from '../../helpers/server/mock-hosted-leases.ts';
import {MockCredentialRehearsal} from '../../helpers/server/legacy-preview/cloud-runner/mock-credential-rehearsal.ts';
import vm from 'node:vm';
import test from 'node:test';
import {Ledger,MockDevices,MockPairing} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {makeWebScript} from '../../helpers/web/workspace.ts';
import type {InboxSection} from '../../helpers/web/inbox/view.ts';
import type {PlanStepView,PlanEdit} from '../../helpers/web/plan/view.ts';
import type {ArtifactChoice,SettingsChoice,TaskBranch} from '../../helpers/web/workspace/views.ts';
import {WebChannelSource} from '../../helpers/protocol/preview.ts';

for(const reactInbox of [false,true])
test('Web Channel controller drives Mock workflows with '+(reactInbox?'React inbox adapter':'source inbox'),async t=>{
  let now=Date.now();
  const dir=await mkdtemp(join(tmpdir(),'rundo-web-controller-')),file=join(dir,'fixture.sqlite');
  const db=new Ledger(file,()=>now),devices=new MockDevices(file,()=>now),hostedDb=new DatabaseSync(file);
  const pairing=new MockPairing(file,'x'.repeat(64),()=>now);
  const hosted=createMockHostedLeases(hostedDb,()=>now,true),credential=new MockCredentialRehearsal(hostedDb,Buffer.alloc(32,17),()=>now,true);
  t.after(async()=>{credential.close();hostedDb.close();pairing.close();devices.close();db.close();await rm(dir,{recursive:true,force:true});});
  const who={tenant:'web-fixture',actor:'owner'},token='web-fixture-token';
  const driver=new MockDriver(),plane=previewControlPlane(db,driver,'preview-mock',()=>60_000,true);
  const app=makeApp(plane,req=>req.headers.get('authorization')==='Bearer '+token?who:undefined,devices,undefined,pairing,false,undefined,false,true,undefined,hosted,undefined,false,credential,async()=>[{name:'fixture-agent',driver:'http-sse',runtime:'cloud',
    capabilities:{tags:['text'],costTier:'low',supportsSteer:false},authPresentation:{authType:'api-key',fields:[{kind:'secret',required:true}]}}]);
  const page=await app.request('/__test/workspace');
  assert.equal(page.status,200);
  assert.match(await page.text(),/\/web\.js/);
  assert.match(page.headers.get('content-security-policy')!,/connect-src 'self'/);
  assert.equal(page.headers.get('cache-control'),'no-store');
  assert.equal((await app.request('/v1/tasks',{method:'POST'})).status,401);
  assert.equal((await app.request('/v1/tasks/'+randomUUID()+'/mock-session-models',{headers:{authorization:'Bearer '+token}})).status,404);
  const layout=await (await app.request('/__test/workspace')).text();
  assert.match(layout,/<aside class="workspace-pane" aria-label="注意力与记录">/);
  assert.match(layout,/role="region" aria-labelledby="canvas-heading"/);
  assert.match(layout,/role="tablist" aria-label="当前任务工作台分区"/);
  assert.match(layout,/id="canvas-hosted" role="tabpanel" aria-labelledby="canvas-tab-hosted" tabindex="0" hidden/);
  assert.match(layout,/<dialog class="local-settings" id="local-settings"/);
  assert.ok(layout.indexOf('id="history-heading"')<layout.indexOf('id="submit-heading"'));
  assert.ok(layout.indexOf('id="task-heading"')<layout.indexOf('id="canvas-heading"'));
  const style=await (await app.request('/web.css')).text();
  assert.match(style,/grid-template-columns:minmax\(0,1fr\)/);
  assert.match(style,/@media\(min-width:74rem\)/);
  assert.match(style,/\.task-topology ul>li:before/);
  const script=reactInbox?makeWebScript(WebChannelSource,true):await (await app.request('/web.js')).text();
  type FixtureFile={name:string;size:number;arrayBuffer:()=>Promise<ArrayBuffer>};
  type Handler=(event:{preventDefault():void;isComposing?:boolean;key?:string})=>void|Promise<void>;
  const elements=new Map<string,{value:string;textContent:string;disabled:boolean;checked:boolean;hidden:boolean;selectionStart:number;selectionEnd:number;files?:FixtureFile[];actions:Map<string,Handler>}>();
  let focused='';
  const attributes=new Map<string,string>();
  const element=(name:string)=>{
    let el=elements.get(name);
    if(!el){el={value:'',textContent:'',disabled:false,checked:false,hidden:false,selectionStart:0,selectionEnd:0,actions:new Map()};elements.set(name,el);}
    return {...el,append(){},addEventListener:(type:string,h:Handler)=>el!.actions.set(type,h),
      get value(){return el!.value;},set value(v){el!.value=v;if(name==='artifact-file'&&v==='')el!.files=[];},
      get files(){return el!.files;},set files(v){el!.files=v;},
      get textContent(){return el!.textContent;},set textContent(v){el!.textContent=v;},
      get disabled(){return el!.disabled;},set disabled(v){el!.disabled=v;},
      get checked(){return el!.checked;},set checked(v){el!.checked=v;},
      get hidden(){return el!.hidden;},set hidden(v){el!.hidden=v;},setAttribute(key:string,value:string){attributes.set(name+':'+key,value);},focus(){focused=name;},
      get selectionStart(){return el!.selectionStart;},set selectionStart(v){el!.selectionStart=v;},
      get selectionEnd(){return el!.selectionEnd;},set selectionEnd(v){el!.selectionEnd=v;},
    };
  };
  const sent:string[]=[],filePosts:string[]=[],planPosts:string[]=[],list:string[]=[],buttons=new Map<string,Handler>();let loseFileAck=false,losePlanAck=false,loseNext=false,streams=0;const cursors:string[]=[];let finishOnStream:(()=>Promise<void>)|undefined;
  let fixtureTrace=false,injectedStream:string|undefined,fixtureDriver=false;
  let dropSteerReviewAck=false;
  const steerReviewPosts:string[]=[];
  let approvalCheck:'unauthorized'|'expired'|'changed'|undefined;
  const approvalPosts:string[]=[];
  let blockedApprovalRead:{id:string;started:()=>void;release:Promise<void>}|undefined;
  const hostedRequests:string[]=[],offerRequests:string[]=[];let loseOfferAck=false;
  let blockOfferRead:{started:()=>void;release:Promise<void>}|undefined;
  let blockStream:{started:()=>void;release:Promise<void>;signal?:AbortSignal}|undefined;
  let blockMentions:{started:()=>void;release:Promise<void>;signal?:AbortSignal}|undefined;
  let blockInbox:{started:()=>void;release:Promise<void>}|undefined;
  let blockDefault:{started:()=>void;release:Promise<void>}|undefined;
  let exposeAliases=false,aliasReads=0,invalidAliases=false;
  let duplicatePairRows=false;
  let blockPairRows:{started:()=>void;release:Promise<void>}|undefined;
  let blockCatalog:{started:()=>void;release:Promise<void>}|undefined;
  let blockAlias:{started:()=>void;release:Promise<void>}|undefined;
  let blockBudget:{started:()=>void;release:Promise<void>}|undefined;
  type DomNode={tag:string;type:string;textContent:string;checked:boolean;handler?:Handler;children:DomNode[];attributes:Map<string,string>;
    append(open:DomNode|string):void;addEventListener(event:string,handler:Handler):void;setAttribute(name:string,value:string):void;};
  const diffChecks:{checked:boolean}[]=[];
  const node=(tag:string):DomNode=>{
    const item:DomNode={tag,type:'',textContent:'',checked:false,children:[],attributes:new Map(),
      append(open){if(typeof open==='string')return;this.children.push(open);list.push(open.textContent);if(open.handler)buttons.set(open.textContent,open.handler);},
      addEventListener(_event,h){this.handler=h;},setAttribute(name,value){this.attributes.set(name,value);}};
    if(tag==='input')diffChecks.push(item);
    return item;
  };
  const topology:DomNode[]=[];
  const topologyList={set textContent(_value:string){topology.length=0;},append(item:DomNode){topology.push(item);}};
  const settingsDialog={open:false,showModal(){this.open=true;},close(){this.open=false;},
    addEventListener:(name:string,handler:Handler)=>element('local-settings').actions.set(name,handler)};
  let confirmRevoke=false,truncateArtifact=false,corruptTree=false,unsafeSettings=false,loseNextTrace=false;
  function mentionGroup(){
    const tracked=new Set<string>();
    return {set textContent(_value:string){for(const key of tracked)buttons.delete(key);tracked.clear();},
      append(entry:{textContent:string;handler?:Handler}){if(entry.handler){tracked.add(entry.textContent);buttons.set(entry.textContent,entry.handler);}}};
  }
  const artifactPicker=mentionGroup(),agentPicker=mentionGroup();
  const markdownBody=node('fixture-markdown-container');
  const markdownPanel={hidden:true};
  const csvBody=node('fixture-csv-body'),csvPanel={hidden:true};
  const noteItems:string[]=[];
  const notesList={set textContent(_value:string){noteItems.length=0;},append(item:{textContent:string}){noteItems.push(item.textContent);}};
  const inboxSections:string[]=[];
  let inboxWrites=0;
  const inbox={set textContent(_value:string){inboxWrites++;inboxSections.length=0;},append(entry:{textContent:string}){if(entry.textContent)inboxSections.push(entry.textContent);}};
  let reactMounted=false;
  const planViewSnapshots:{rows:PlanStepView[];editable:boolean;edit:PlanEdit}[]=[];
  const pairNodeDisplay:string[]=[];
  const pairNodeList={set textContent(_value:string){pairNodeDisplay.length=0;},
    append(row:{textContent:string}){pairNodeDisplay.push(row.textContent);}};
  const rundoInboxView={mountScheduleList(){
    return {render(view:ScheduleListProps){
      buttons.delete('停止定时任务');buttons.delete('查看上次任务');
      for(const row of view.rows)if(view.enabled){
        if(row.stoppable)buttons.set('停止定时任务',()=>view.stop(row.id));
        if(row.hasLast)buttons.set('查看上次任务',()=>view.openLast(row.id));
      }
    }};
  },mountObserveProposals(){
    return {render(view:ObserveProposalProps){
      buttons.delete('忽略这条观察提议');
      for(const row of view.rows)if(view.dismissEnabled)buttons.set('忽略这条观察提议',()=>view.dismiss(row.id));
    }};
  },mountPairInventory(){
    return {render(view:PairInventoryProps){
      const read=element('pair-nodes-read');read.disabled=!view.readEnabled;read.addEventListener('click',view.read);
      element('pair-nodes-status').textContent=view.status;
      pairNodeDisplay.splice(0,pairNodeDisplay.length,...view.rows.map(row=>row.nodeId+' · '+row.label));
    }};
  },mountCatalog(){
    return {render(view:CatalogViewProps){
      const read=element('catalog-read');read.disabled=!view.readEnabled;read.addEventListener('click',view.read);
      element('catalog-output').textContent=view.rows.map(row=>[row.title,row.tags,row.auth,...row.fields].filter(Boolean).join('\n')).join('\n');
    }};
  },mountWorkspaceAliases(){
    return {render(view:WorkspaceAliasViewProps){
      const read=element('settings-workspace-read');
      read.disabled=!view.readEnabled;element('settings-workspace-output').textContent=view.output;
      read.addEventListener('click',view.read);
    }};
  },mountBudgetPreference(){
    return {render(view:BudgetPreferenceProps){
      const limit=element('mock-budget-limit'),read=element('mock-budget-read'),save=element('mock-budget-save'),
        clear=element('mock-budget-clear');
      limit.value=view.text;limit.disabled=!view.choiceEnabled;read.disabled=!view.readEnabled;
      save.disabled=!view.saveEnabled;clear.disabled=!view.clearEnabled;element('mock-budget-output').textContent=view.output;
      limit.addEventListener('input',()=>view.change(limit.value));
      read.addEventListener('click',view.read);element('mock-budget-form').addEventListener('submit',view.save);
      clear.addEventListener('click',view.clear);
    }};
  },mountActionLimit(){
    return {render(view:ActionLimitViewProps){
      const value=element('action-limit-value'),read=element('action-limit-read'),save=element('action-limit-save');
      value.value=view.value;value.disabled=!view.choiceEnabled;read.disabled=!view.readEnabled;save.disabled=!view.saveEnabled;
      element('action-limit-current').textContent=view.feedback;
      value.addEventListener('input',()=>view.change(value.value));
      read.addEventListener('click',view.read);save.addEventListener('click',view.save);
    }};
  },mountWatchdog(){
    return {render(view:WatchdogViewProps){
      const value=element('watchdog-value'),read=element('watchdog-read'),save=element('watchdog-save');
      value.checked=view.value;value.disabled=!view.choiceEnabled;read.disabled=!view.readEnabled;save.disabled=!view.saveEnabled;
      element('watchdog-current').textContent=view.feedback;
      value.addEventListener('change',()=>view.change(value.checked));
      read.addEventListener('click',view.read);save.addEventListener('click',view.save);
    }};
  },mountDepthPreference(){
    return {render(view:DepthPreferenceProps){
      const select=element('depth-value'),read=element('depth-read'),save=element('depth-save');
      select.value=view.value;select.disabled=!view.choiceEnabled;
      read.disabled=!view.readEnabled;save.disabled=!view.saveEnabled;
      element('depth-current').textContent=view.feedback;
      select.addEventListener('change',()=>view.change(select.value));
      read.addEventListener('click',view.read);save.addEventListener('click',view.save);
    }};
  },mountTemplatePreference(){
    return {render(view:TemplatePreferenceProps){
      const read=element('step-pool-read'),save=element('step-pool-save');
      read.disabled=!view.readEnabled;save.disabled=!view.saveEnabled;
      element('step-pool-current').textContent=view.feedback;
      for(const id of ['inspect','prepare','check']){
        const input=element('step-pool-'+id);input.checked=view.selected.includes(id);input.disabled=!view.choiceEnabled;
        input.addEventListener('change',()=>view.change(id,input.checked));
      }
      read.addEventListener('click',view.read);save.addEventListener('click',view.save);
    }};
  },mountApprovalPreference(){
    return {render(view:ApprovalPreferenceProps){
      const select=element('web-policy-mode'),read=element('web-policy-read'),save=element('web-policy-save');
      select.value=view.mode;select.disabled=!view.choiceEnabled;
      read.disabled=!view.readEnabled;save.disabled=!view.saveEnabled;
      element('web-policy-current').textContent=view.feedback;
      select.addEventListener('change',()=>view.change(select.value));
      read.addEventListener('click',view.read);save.addEventListener('click',view.save);
    }};
  },mountComposerPreference(){
    return {render(view:ComposerPreferenceProps){
      const select=element('composer-default-mode'),read=element('composer-default-read'),save=element('composer-default-save');
      select.value=view.mode;select.disabled=!view.choiceEnabled;
      read.disabled=!view.readEnabled;save.disabled=!view.saveEnabled;
      element('composer-default-plan-option').disabled=!view.planAllowed;
      element('composer-default-current').textContent=view.feedback;
      select.addEventListener('change',()=>view.change(select.value));
      read.addEventListener('click',view.read);save.addEventListener('click',view.save);
    }};
  },mountTaskApproval(){
    return {clear(){for(const id of ['approve','reject'])element(id).disabled=true;},
      render(enabled:boolean,decide:(kind:'approve'|'reject')=>unknown){
        for(const kind of ['approve','reject'] as const){
          element(kind).disabled=!enabled;
          element(kind).addEventListener('click',()=>decide(kind) as void);
        }
      }};
  },mountArtifacts(){
    const names=new Set<string>();
    const clear=()=>{for(const name of names)buttons.delete(name);names.clear();};
    return {clear,render(choices:ArtifactChoice[],take:(id:string,key:string)=>unknown){
      clear();
      for(const row of choices)for(const action of row.actions){
        names.add(action.label);buttons.set(action.label,()=>take(row.id,action.key) as void);
      }
    }};
  },mountTree(target:unknown){
    assert.equal(target,topologyList);
    return {clear(){topology.length=0;},render(branches:TaskBranch[],open:(id:string)=>unknown){
      const draw=(rows:TaskBranch[]):DomNode[]=>rows.map(row=>{
        const item=node('li'),button=node('button');button.textContent=row.label;
        if(row.current)button.setAttribute('aria-current','true');
        button.addEventListener('click',()=>open(row.id) as void);
        item.append(button);
        if(row.children.length){
          const group=node('ul');for(const child of draw(row.children))group.append(child);item.append(group);
        }
        return item;
      });
      topology.splice(0,topology.length,...draw(branches));
    }};
  },mountSettings(){
    return {render(choices:SettingsChoice[],select:(panel:string)=>unknown){
      for(const choice of choices){
        const button=element(choice.id);
        button.setAttribute('aria-pressed',String(choice.active));
        button.addEventListener('click',()=>select(choice.panel) as void);
      }
    }};
  },mountPlan(){
    return {clear(){planViewSnapshots.length=0;},render(rows:PlanStepView[],editable:boolean,edit:PlanEdit){
      planViewSnapshots.push({rows,editable,edit});
    }};
  },mount(target:unknown){
    assert.equal(target,inbox);reactMounted=true;
    const keys=new Set<string>();
    const clear=()=>{inboxWrites++;inboxSections.length=0;for(const key of keys)buttons.delete(key);keys.clear();};
    return {clear,render(sections:InboxSection[]){
      clear();
      for(const section of sections){
        inboxSections.push(section.title);
        for(const row of section.rows)if(row.open){
          keys.add(row.text);
          buttons.set(row.text,row.open as Handler);
          if(section.summary)inboxSections.push(row.text);
        }
      }
    }};
  }};
  const renderedLists=new Set(['task-list','web-artifacts','diff-blocks-list','schedule-items','schedule-observations','project-history-items','web-timeline','risk-review-items','plan-steps','pair-nodes-list','route-node-options']);
  vm.runInNewContext(script,{
    document:{getElementById:(name:string)=>name==='local-settings'?settingsDialog:name==='web-inbox'?inbox:name==='project-artifact-picks'?artifactPicker:name==='agent-picks'?agentPicker:name==='report-note-items'?notesList:name==='csv-body'?csvBody:name==='csv-preview'?csvPanel:name==='markdown-body'?markdownBody:name==='markdown-preview'?markdownPanel:name==='web-tree'?topologyList:name==='pair-nodes-list'?pairNodeList:renderedLists.has(name)?{textContent:'',append(){}}:element(name),createElement:node},window:{addEventListener:()=>{},confirm:()=>confirmRevoke},crypto,
    AbortController,setTimeout,clearTimeout,TextDecoder,TextEncoder,rundoInboxView,
    fetch:async(url:string,config:RequestInit)=>{
      assert.ok(url.startsWith('/v1/tasks')||url.startsWith('/v1/web/')||url.startsWith('/v1/artifacts/')||url.startsWith('/v1/mock/'));assert.ok(!url.includes(token));
      assert.equal(config.redirect,'error');assert.equal(config.credentials,'omit');
      if(url.includes('/events?')){
        streams++;cursors.push(new Headers(config.headers).get('last-event-id')!);
        if(blockStream){const block=blockStream;block.signal=config.signal??undefined;block.started();await block.release;}
        if(injectedStream!==undefined){
          const data=injectedStream;injectedStream=undefined;
          return new Response(data,{headers:{'Content-Type':'text/event-stream'}});
        }
        const finish=finishOnStream;finishOnStream=undefined;
        if(finish)await finish();
      }
      if(blockOfferRead&&url.endsWith('/mock-device-offers')){
        const blocked=blockOfferRead;blockOfferRead=undefined;
        const captured=await app.request(url,config);blocked.started();await blocked.release;
        return captured; // Simulate a late response regardless of abort.
      }
      if(blockMentions&&url.startsWith('/v1/mock/web-project-artifacts?')&&config.method==='GET'){
        const pending=blockMentions;blockMentions=undefined;pending.signal=config.signal??undefined;
        const captured=await app.request(url,config);pending.started();await pending.release;return captured;
      }
      if(blockInbox&&url==='/v1/web/inbox'&&config.method==='GET'){
        const blocked=blockInbox;blockInbox=undefined;
        const captured=await app.request(url,config);blocked.started();await blocked.release;
        return captured; // Deliberately ignore abort to exercise the stale-response fence.
      }
      if(url==='/v1/mock/pair/nodes'&&(blockPairRows||duplicatePairRows)){
        assert.equal(config.method,'GET');assert.equal(config.body,undefined);
        const connection=await app.request(url,config);
        assert.equal(connection.status,200);
        const result=await connection.json();
        if(blockPairRows){const gate=blockPairRows;blockPairRows=undefined;gate.started();await gate.release;}
        return Response.json({...result,nodes:result.nodes.flatMap((row:{nodeId:string;state:string})=>{
          const added={...row,credential:'never-render-credential',path:'/never-render-path'};
          return duplicatePairRows?[added,added]:[added];
        })});
      }
      if(blockCatalog&&url==='/v1/mock/agents'){
        const gate=blockCatalog;blockCatalog=undefined;
        const pending=await app.request(url,config);gate.started();await gate.release;return pending;
      }
      if(url==='/v1/mock/local-workspace-aliases'){
        assert.equal(config.method,'GET');assert.equal(config.body,undefined);
        assert.equal(new Headers(config.headers).get('authorization'),'Bearer '+token);
        aliasReads++;
        if(blockAlias){const gate=blockAlias;blockAlias=undefined;gate.started();await gate.release;}
        return Response.json({mockOnly:true,workspaces:[
          {alias:invalidAliases?'/never-render-this':'sample-on',state:'available',path:'fixture-should-not-leak'},
          {alias:'sample-off',state:'unavailable'},
        ]});
      }
      if(blockBudget&&url==='/v1/mock/hosted/budget'&&config.method==='GET'){
        const held=blockBudget;blockBudget=undefined;
        const response=await app.request(url,config);held.started();await held.release;return response;
      }
      if(blockDefault&&url==='/v1/mock/web-composer-default'&&config.method==='GET'){
        const blocked=blockDefault;blocked.started();await blocked.release;
      }
      if(url.startsWith('/v1/mock/hosted/'))hostedRequests.push(config.method+' '+url);
      if(config.method==='GET'&&/^\/v1\/tasks\/[0-9a-f-]+$/.test(url)){
        if(fixtureDriver){
          const data=await (await app.request(url,config)).json();
          return Response.json({task:{...data.task,driverId:'synthetic-non-mock-adapter'}});
        }
        if(approvalCheck==='unauthorized'){approvalCheck=undefined;return new Response(null,{status:401});}
        if(approvalCheck==='expired'||approvalCheck==='changed'){
          const variant=approvalCheck;approvalCheck=undefined;
          const original=await app.request(url,config);
          const data=await original.json() as {task:{approval:{state:string;actionDigest:string}}};
          if(variant==='expired')data.task.approval.state='expired';
          else data.task.approval.actionDigest=data.task.approval.actionDigest==='f'.repeat(64)?'0'.repeat(64):'f'.repeat(64);
          return Response.json(data);
        }
        if(blockedApprovalRead&&url==='/v1/tasks/'+blockedApprovalRead.id){
          const current=blockedApprovalRead;blockedApprovalRead=undefined;
          const response=await app.request(url,config);current.started();await current.release;
          return response; // Simulate a response already queued when the session was locked.
        }
      }
      if(config.method==='POST'&&url.endsWith('/approval'))approvalPosts.push(url);
      const response=await app.request(url,config);
      if(config.method==='POST'&&url.endsWith('/steering/review-dismiss')){
        steerReviewPosts.push(JSON.parse(String(config.body)).requestId);
        if(dropSteerReviewAck){dropSteerReviewAck=false;throw Error('lost steering review acknowledgement');}
      }
      if(fixtureTrace&&url.endsWith('/trace')&&response.ok)
        return Response.json({events:Array.from({length:50},(_,i)=>({
          seq:i+1,kind:'state',state:'running',stdout:'synthetic-forbidden-output',
        }))});
      if(loseNextTrace&&url.endsWith('/trace')){
        loseNextTrace=false;
        return new Response(null,{status:503});
      }
      if(url==='/v1/mock/device-offers'&&config.method==='POST'){
        offerRequests.push(JSON.parse(String(config.body)).requestId);
        if(loseOfferAck){loseOfferAck=false;throw Error('lost Mock offer reply');}
      }
      if(unsafeSettings&&url==='/v1/mock/capabilities'&&response.ok)return Response.json({...(await response.json()),realProviders:true});
      if(exposeAliases&&url==='/v1/mock/capabilities'&&response.ok){
        const cap=await response.json();
        return Response.json({...cap,local:{...cap.local,workspaceAliases:true}});
      }
      if(corruptTree&&url.endsWith('/tree?mockTiming=1')&&response.ok){
        const unsafe=await response.json() as {nodes:{depth:number;parentId:string|null}[]};
        const child=unsafe.nodes.find(row=>row.depth>0);
        if(child)child.parentId=randomUUID();
        return Response.json(unsafe);
      }
      if(truncateArtifact&&/^\/v1\/artifacts\/[a-f0-9-]+$/.test(url)){
        await response.body?.cancel();
        return new Response('partial',{headers:response.headers});
      }
      if(config.method==='POST'&&url.endsWith('/artifacts')&&config.body){
        const payload=JSON.parse(String(config.body));
        if(payload.name==='capsule.txt'){
          filePosts.push(payload.requestId);
          if(loseFileAck){loseFileAck=false;throw Error('lost file acknowledgement');}
        }
      }
      if(config.method==='POST'&&url==='/v1/mock/web-plans'){
        planPosts.push(JSON.parse(String(config.body)).requestId);
        if(losePlanAck){losePlanAck=false;throw Error('lost Mock plan acknowledgement');}
      }
      if(url==='/v1/tasks'&&config.method==='POST'){
        sent.push(JSON.parse(String(config.body)).messageId);
        if(loseNext){loseNext=false;throw Error('lost after commit');}
      }
      return response;
    },
  });
  async function fire(name:string,event='click',state:{isComposing?:boolean;key?:string;altKey?:boolean;keyCode?:number}={}){
    const action=element(name).actions.get(event);
    assert.ok(action,name);
    await action({preventDefault(){},...state});
  }
  const details=()=>JSON.parse(element('web-output').textContent);
  assert.equal(reactMounted,reactInbox);
  assert.equal(element('session-model-panel').hidden,true);
  assert.equal(element('canvas-execution').hidden,true);
  assert.equal(attributes.get('canvas-tab-artifacts:aria-selected'),'true');
  await fire('canvas-tab-execution');
  assert.equal(element('canvas-artifacts').hidden,true);
  assert.equal(element('canvas-execution').hidden,false);
  await fire('canvas-tab-execution','keydown',{key:'ArrowRight'});
  assert.equal(focused,'canvas-tab-hosted');
  assert.equal(attributes.get('canvas-tab-hosted:tabindex'),'0');
  assert.equal(attributes.get('canvas-tab-execution:tabindex'),'-1');
  assert.equal(element('canvas-hosted').hidden,false);
  await fire('canvas-tab-hosted','keydown',{key:'Home'});
  assert.equal(focused,'canvas-tab-artifacts');
  assert.equal(element('canvas-artifacts').hidden,false);
  assert.equal(element('send').disabled,true);
  assert.equal(element('composer-fast-run').disabled,true);
  assert.equal(element('inspect-runtime').disabled,true);
  element('web-token').value=token;
  await fire('unlock-form','submit');
  assert.equal(inboxSections[0],'需要核对');
  assert.equal(element('inbox-feedback').textContent,'');
  assert.equal(element('web-token').value,'');
  await fire('inspect-runtime');
  assert.match(element('runtime-output').textContent,/SQLite（默认）/);
  assert.match(element('runtime-output').textContent,/本机 Agent 声明：可用/);
  assert.match(element('runtime-output').textContent,/设备配对：可用/);
  assert.doesNotMatch(element('runtime-output').textContent,/web-fixture/);
  // The header action goes directly to the existing capability-checked Safety panel.
  element('web-pulse-budget').hidden=false;element('web-pulse-budget').disabled=false;
  await fire('web-pulse-budget');
  assert.equal(settingsDialog.open,true);
  assert.equal(element('settings-safety').hidden,false);
  assert.equal(element('settings-mock-budget').hidden,false);
  assert.equal(element('settings-providers').hidden,true);
  assert.equal(focused,'mock-budget-heading');
  await fire('settings-close');
  unsafeSettings=true;
  await fire('settings-open');
  assert.equal(settingsDialog.open,false);
  unsafeSettings=false;
  exposeAliases=true;
  await fire('settings-open');
  assert.equal(settingsDialog.open,true);
  assert.equal(element('settings-providers').hidden,false);
  assert.equal(element('settings-catalog').hidden,false);
  assert.equal(element('settings-orchestration').hidden,true);
  await fire('catalog-read');
  assert.match(element('catalog-output').textContent,/API 密钥（不接收凭据）/);
  assert.match(element('catalog-output').textContent,/密钥（必填声明）/);
  const catalogResult=element('catalog-output');
  assert.match(catalogResult.textContent,/fixture-agent/);
  await fire('settings-show-orchestration');
  assert.equal(catalogResult.textContent,'');
  assert.equal(element('catalog-read').disabled,true);
  await fire('settings-show-providers');
  const catalogStarted=Promise.withResolvers<void>(),catalogRelease=Promise.withResolvers<void>();
  blockCatalog={started:catalogStarted.resolve,release:catalogRelease.promise};
  const staleCatalog=fire('catalog-read');await catalogStarted.promise;
  await fire('settings-show-safety');await fire('settings-show-providers');
  catalogRelease.resolve();await staleCatalog;
  assert.equal(catalogResult.textContent,'');
  await fire('catalog-read');
  assert.match(catalogResult.textContent,/fixture-agent/);

  assert.equal(element('catalog-web-declarations').hidden,false);
  const name='web-declared-acp';
  const manifest=JSON.stringify({name,displayName:'Discard title',version:'1.0.0',driver:'acp',runtime:'local',
    entry:'discard scanner-command',capabilities:{tags:['fixture'],costTier:'low',supportsSteer:false}});
  element('catalog-web-manifest').value=manifest;
  await fire('catalog-web-form','submit');
  assert.match(element('catalog-web-output').textContent,/web-declared-acp/);
  assert.doesNotMatch(element('catalog-web-output').textContent,/Discard title|scanner-command/);
  assert.equal(element('catalog-web-save').disabled,false);
  assert.equal(db.mockWebAgentDeclarations(who).length,0);
  element('catalog-web-manifest').value=manifest;
  await fire('catalog-web-manifest','input');
  assert.equal(element('catalog-web-save').disabled,true);
  await fire('catalog-web-form','submit');
  await fire('catalog-web-save');
  assert.match(element('catalog-web-output').textContent,/未验证或连接 Agent/);
  assert.equal(db.mockWebAgentDeclarations(who)[0]?.name,name);
  await fire('catalog-web-list');
  assert.match(element('catalog-web-output').textContent,/web-declared-acp/);
  assert.equal(driver.starts,0);
  await fire('settings-show-orchestration');
  assert.equal(element('settings-providers').hidden,true);
  const previousSettingsAction=element('settings-show-orchestration').actions.get('click')!;
  assert.match(element('settings-modes').textContent,/直连不会创建子任务/);
  await fire('settings-show-nodes');
  assert.equal(element('settings-nodes').hidden,false);
  assert.equal(element('settings-pairing').hidden,false);
  assert.equal(element('settings-channels').hidden,true);
  assert.equal(element('pair-inventory').hidden,false);
  const aliasButton=element('settings-workspace-read'),aliasResult=element('settings-workspace-output');
  assert.equal(aliasButton.disabled,false);
  await fire('settings-workspace-read');
  assert.equal(aliasResult.textContent,'sample-on：可用\nsample-off：不可用');
  assert.equal(aliasReads,1);
  await fire('settings-show-orchestration');
  assert.equal(aliasResult.textContent,'');
  assert.equal(aliasButton.disabled,true);
  await fire('settings-workspace-read');
  assert.equal(aliasReads,1);
  await fire('settings-show-nodes');
  invalidAliases=true;await fire('settings-workspace-read');invalidAliases=false;
  assert.equal(aliasResult.textContent,'');
  const aliasStarted=Promise.withResolvers<void>(),aliasRelease=Promise.withResolvers<void>();
  blockAlias={started:aliasStarted.resolve,release:aliasRelease.promise};
  const staleAlias=fire('settings-workspace-read');await aliasStarted.promise;
  await fire('settings-show-safety');await fire('settings-show-nodes');
  aliasRelease.resolve();await staleAlias;
  assert.equal(aliasResult.textContent,'');
  await fire('settings-workspace-read');
  assert.equal(aliasResult.textContent,'sample-on：可用\nsample-off：不可用');
  assert.equal(aliasReads,4);
  await fire('pair-nodes-read');
  assert.match(element('pair-nodes-status').textContent,/暂无已配对/);
  await fire('settings-close');
  assert.equal(settingsDialog.open,false);
  assert.equal(aliasResult.textContent,'');
  assert.equal(catalogResult.textContent,'');
  exposeAliases=false;
  await fire('settings-open');
  assert.equal(element('settings-workspace-aliases').hidden,true);
  if(reactInbox){
    await previousSettingsAction({preventDefault(){}});
    assert.equal(element('settings-providers').hidden,false);
  }
  await fire('settings-close');
  assert.equal(element('settings-nodes').hidden,true);

  element('thread-preview-id').value='CFIXTURE:1000000000.000001';
  await fire('thread-preview-id','input');
  assert.equal(element('thread-preview-submit').disabled,false);
  await fire('thread-preview-form','submit');
  assert.match(element('web-status').textContent,/未开启模拟渠道/);
  assert.equal(element('thread-preview-output').textContent,'');
  element('pair-node').value='proof-pair-node';
  await fire('pair-node','input');
  await fire('pair-status');
  assert.match(element('web-status').textContent,/尚未模拟配对/);
  await fire('pair-issue');
  const code=/[0-9]{6}$/.exec(element('pair-issued').textContent)?.[0];
  assert.ok(code);
  element('pair-code').value=code;
  await fire('pair-form','submit');
  assert.match(element('web-status').textContent,/配对已完成/);
  assert.equal(element('pair-code').value,'');
  assert.equal(element('pair-issued').textContent,'');
  const grantNode={v:1 as const,nodeId:'proof-pair-node'};
  const pairLease=devices.request(who,{...grantNode,op:'register',requestId:randomUUID()}).leaseId!;
  await fire('settings-open');await fire('settings-show-nodes');
  await fire('pair-nodes-read');
  assert.match(element('pair-nodes-status').textContent,/已配对 1 个/);
  assert.match(pairNodeDisplay[0]??'',/^proof-pair-node · /);
  await fire('settings-show-safety');
  assert.deepEqual(pairNodeDisplay,[]);
  assert.equal(element('pair-nodes-read').disabled,true);
  await fire('settings-show-nodes');
  duplicatePairRows=true;await fire('pair-nodes-read');duplicatePairRows=false;
  assert.deepEqual(pairNodeDisplay,[]);
  const pairRowsStarted=Promise.withResolvers<void>(),pairRowsRelease=Promise.withResolvers<void>();
  blockPairRows={started:pairRowsStarted.resolve,release:pairRowsRelease.promise};
  const stalePairRows=fire('pair-nodes-read');await pairRowsStarted.promise;
  await fire('settings-show-orchestration');await fire('settings-show-nodes');
  pairRowsRelease.resolve();await stalePairRows;
  assert.deepEqual(pairNodeDisplay,[]);
  await fire('pair-nodes-read');
  assert.equal(pairNodeDisplay.length,1);

  await fire('settings-close');
  assert.equal(element('pair-nodes-status').textContent,'');
  await fire('pair-revoke');
  assert.deepEqual(devices.request(who,{...grantNode,leaseId:pairLease,op:'snapshot'}),{v:1,nextAfter:0,state:null});
  confirmRevoke=true;
  await fire('pair-revoke');
  assert.match(element('web-status').textContent,/撤销配对/);
  assert.throws(()=>devices.request(who,{...grantNode,leaseId:pairLease,op:'snapshot'}),/offline/);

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
  assert.match(element('web-task-context').textContent,/Mock 动作已用 0 \/ 30/);
  assert.equal(element('approve').disabled,false);
  assert.doesNotMatch(element('web-output').textContent,/synthetic prompt|web-fixture-token|actionDigest/);
  await plane.tick(who,first.id);
  assert.equal(driver.starts,0);
  await fire('hosted-plan');
  assert.match(element('web-status').textContent,/尚未预约/);
  await fire('hosted-reserve');
  assert.equal(JSON.parse(element('hosted-output').textContent).state,'active');
  assert.equal(element('hosted-provision').disabled,true);
  await fire('approve');
  await fire('hosted-provision');
  const fixture=JSON.parse(element('hosted-output').textContent);
  assert.equal(fixture.state,'ready');assert.match(fixture.resourceId,/^fixture_/);
  assert.equal(fixture.providerStarted,false);
  await fire('hosted-seal');
  assert.deepEqual(JSON.parse(element('hosted-output').textContent),{credentialState:'sealed',providerStarted:false});
  await fire('hosted-consume');
  assert.deepEqual(JSON.parse(element('hosted-output').textContent),{credentialState:'verified',providerStarted:false});
  assert.equal(element('hosted-consume').disabled,true);
  assert.equal(element('handoff-begin').disabled,false);
  await fire('handoff-begin');
  assert.match(element('handoff-status').textContent,/等待接管演练/);
  assert.equal(element('handoff-resume').disabled,true);
  await fire('inbox-read');
  assert.ok(buttons.has('查看待接管演练 '+first.id));
  await fire('handoff-claim');
  assert.match(element('handoff-status').textContent,/等待交还/);
  await fire('inbox-read');
  const resumeFromInbox=buttons.get('查看待交还演练 '+first.id);
  assert.ok(resumeFromInbox);
  element('web-id').value=randomUUID();
  await fire('web-id','input');
  assert.equal(element('handoff-resume').disabled,true);
  hostedRequests.length=0;
  await resumeFromInbox({preventDefault(){}});
  assert.equal(details().id,first.id);
  assert.equal(focused,'canvas-tab-hosted');
  assert.equal(element('canvas-hosted').hidden,false);
  assert.match(element('handoff-status').textContent,/等待交还/);
  assert.equal(element('handoff-resume').disabled,false);
  assert.equal(element('hosted-provision').disabled,true);
  assert.equal(element('hosted-seal').disabled,true);
  assert.equal(hostedRequests.length,2);
  assert.match(hostedRequests[0]!,/^GET \/v1\/mock\/hosted\/leases\/[a-f0-9-]+$/);
  assert.equal(hostedRequests[1],hostedRequests[0]+'/browser-rehearsal');
  await fire('handoff-resume');
  assert.match(element('handoff-status').textContent,/未改动任务/);
  assert.equal(details().state,'queued');
  await fire('hosted-release');
  assert.equal(JSON.parse(element('hosted-output').textContent).state,'released');
  assert.equal(element('handoff-claim').disabled,true);
  await fire('handoff-read');
  assert.match(element('handoff-status').textContent,/已结束/);
  assert.equal(details().approval,'approved');
  inboxSections.length=0;
  const running=await plane.tick(who,first.id);
  assert.equal(running?.state,'running');
  now+=123;
  for(let i=0;i<4;i++)db.deferRecovery(who,first.id);
  await fire('refresh');
  assert.match(element('web-recovery').textContent,/不会重新派发/);
  assert.equal(details().nodes[0].mockObservedMs,123);
  assert.match(topology[0]!.children[0]!.textContent,/已观察 123 毫秒/);
  assert.deepEqual(details().recovery,{pausedUntil:now+120_000});
  await fire('inbox-read');
  assert.ok(buttons.has(first.id+' · 恢复待核对（未重新派发）'));
  const recoveryInbox=async(actorToken=token)=>(await (await app.request('/v1/web/inbox',{headers:{authorization:'Bearer '+actorToken}})).json()) as {groups:{tasks:{id:string;reason?:string;state:string;approval:string}[]}[]};
  const pendingRecovery=await recoveryInbox();
  assert.deepEqual(pendingRecovery.groups[0].tasks.find(row=>row.id===first.id),
    {id:first.id,reason:'recovery',state:'running',approval:'approved'});
  assert.doesNotMatch(JSON.stringify(pendingRecovery),/pausedUntil|synthetic prompt|actionDigest/);
  inboxSections.length=0;
  db.clearRecovery(who,first.id);
  assert.equal((await recoveryInbox()).groups[0].tasks.some(row=>row.id===first.id),false);
  assert.ok((await recoveryInbox()).groups[1].tasks.some(row=>row.id===first.id));
  await fire('refresh');
  assert.equal(element('web-recovery').textContent,'');
  await fire('refresh');
  await fire('steer-list');
  assert.equal(element('steer-send').disabled,false);
  element('steer-text').value='private steering fixture';
  await fire('steer-form','submit');
  assert.match(element('steer-output').textContent,/pending/);
  assert.doesNotMatch(element('steer-output').textContent,/private steering/);
  await plane.tick(who,first.id);
  await fire('steer-list');
  assert.match(element('steer-output').textContent,/acknowledged/);

  const beforeReview=driver.steerMock.bind(driver),beforeConfirm=confirmRevoke;
  driver.steerMock=async()=>{throw Error('lost steering acknowledgement');};
  element('steer-text').value='another private instruction';
  await fire('steer-form','submit');
  await plane.tick(who,first.id);
  driver.steerMock=beforeReview;
  await fire('steer-list');
  assert.equal(element('steer-review-form').hidden,false);
  confirmRevoke=false;
  await fire('steer-review-form','submit');
  assert.equal(steerReviewPosts.length,0);
  confirmRevoke=true;dropSteerReviewAck=true;
  await fire('steer-review-form','submit');
  assert.match(element('web-status').textContent,/没有取得确认/);
  await fire('steer-review-form','submit');
  assert.equal(steerReviewPosts.length,2);
  assert.equal(steerReviewPosts[0],steerReviewPosts[1]);
  assert.equal(element('steer-review-form').hidden,true);
  assert.match(element('steer-output').textContent,/dismissed/);
  assert.doesNotMatch(element('steer-output').textContent,/another private instruction|digest/);
  assert.match(element('web-status').textContent,/对端是否执行仍未确认/);
  assert.equal(db.get(who,first.id)?.state,'running');
  confirmRevoke=beforeConfirm;

  const mockNode={v:1 as const,nodeId:'web-fixture-node'};
  const otherNode={v:1 as const,nodeId:'a-alternative'};
  const alternate=devices.request(who,{...otherNode,op:'register',requestId:randomUUID()}).leaseId!;
  devices.request(who,{...otherNode,leaseId:alternate,op:'status',seq:1,state:'idle'});
  const {leaseId}=devices.request(who,{...mockNode,op:'register',requestId:randomUUID()});
  devices.request(who,{...mockNode,leaseId:leaseId!,op:'status',seq:1,state:'idle'});
  await fire('refresh');
  await fire('route-recover-status');
  assert.match(element('route-recover-feedback').textContent,/没有模拟指派记录/);
  assert.equal(element('route-recover-records').textContent,'');
  element('route-location').value='local';
  await fire('route-nodes-read');
  assert.match(element('web-status').textContent,/2 个空闲模拟节点/);
  element('route-node').value='unknown';
  await fire('route-form','submit');
  assert.match(element('web-status').textContent,/没有满足条件/);
  assert.equal(element('route-offer').disabled,true);
  element('route-node').value=mockNode.nodeId;
  await fire('route-form','submit');
  assert.equal(JSON.parse(element('route-output').textContent).nodeId,mockNode.nodeId);
  assert.equal(element('route-offer').disabled,false);
  loseOfferAck=true;
  await fire('route-offer');
  assert.equal(element('route-node').disabled,true);
  assert.equal(element('route-offer').disabled,false);
  await fire('route-form','submit');
  await fire('route-offer');
  assert.equal(offerRequests.length,2);
  assert.equal(offerRequests[0],offerRequests[1]);
  const mockOffer=JSON.parse(element('route-output').textContent);
  assert.equal(mockOffer.acceptedByDevice,false);
  assert.equal(element('route-node').disabled,true);
  await fire('route-form','submit');
  assert.equal(JSON.parse(element('route-output').textContent).offerId,mockOffer.offerId);
  devices.request(who,{...mockNode,leaseId:leaseId!,op:'offer_ack',offerId:mockOffer.offerId});
  devices.request(who,{...mockNode,leaseId:leaseId!,op:'offer_report',offerId:mockOffer.offerId,seq:1,checkpoint:'started'});
  await fire('route-checkpoints');
  assert.deepEqual(JSON.parse(element('route-output').textContent),{mockOnly:true,state:'accepted',expiresAt:now+60_000,events:[{seq:1,checkpoint:'started'}]});
  confirmRevoke=false;
  await fire('route-revoke');
  assert.equal(devices.offerOverview(who,mockOffer.offerId)?.state,'accepted');
  confirmRevoke=true;
  await fire('route-revoke');
  assert.equal(devices.offerOverview(who,mockOffer.offerId)?.state,'withdrawn');
  assert.equal(db.get(who,first.id)?.state,'running');
  assert.equal(element('route-revoke').disabled,true);
  confirmRevoke=false;
  const readPath='/v1/tasks/'+first.id+'/mock-device-offers';
  assert.equal((await app.request(readPath)).status,401);
  const ownerHeaders={authorization:'Bearer '+token};
  const absent=await app.request('/v1/tasks/'+randomUUID()+'/mock-device-offers',{headers:ownerHeaders});
  assert.equal(absent.status,404);
  const beforeOfferPosts=offerRequests.length;
  const reopenedId=first.id;
  element('web-id').value='';
  await fire('web-id','input');
  element('web-id').value=reopenedId;
  await fire('find-form','submit');
  assert.equal(element('route-checkpoints').disabled,true);
  await fire('route-recover-status');
  assert.match(element('route-recover-records').textContent,/指派已撤回/);
  assert.match(element('route-recover-feedback').textContent,/不是任务终态，未重新派发/);
  const history=JSON.stringify(await (await app.request(readPath,{headers:ownerHeaders})).json());
  assert.doesNotMatch(history,new RegExp(leaseId+'|'+mockOffer.offerId+'|web-fixture-node|synthetic prompt'));
  assert.equal(offerRequests.length,beforeOfferPosts);
  const offerEntered=Promise.withResolvers<void>(),offerRelease=Promise.withResolvers<void>();
  blockOfferRead={started:offerEntered.resolve,release:offerRelease.promise};
  const lateOffer=fire('route-recover-status');
  await offerEntered.promise;
  await fire('lock');
  offerRelease.resolve();
  await lateOffer;
  assert.equal(element('route-recover-records').textContent,'');
  assert.equal(element('route-recover-feedback').textContent,'');
  element('web-token').value=token;
  await fire('unlock-form','submit');
  element('web-id').value=reopenedId;
  await fire('find-form','submit');

  await fire('refresh');
  element('artifact-name').value='sample.txt';
  element('artifact-text').value='<b>Mock artifact</b>';
  await fire('artifact-form','submit');
  const artifact=buttons.get('sample.txt');
  assert.ok(artifact);
  await artifact({preventDefault(){}});
  assert.equal(element('artifact-output').textContent,'<b>Mock artifact</b>');
  assert.equal(element('report-selection').value,'<b>Mock artifact</b>');
  element('report-note-text').value='只阅读，不外发';
  await fire('report-note-form','submit');
  assert.match(element('artifact-output').textContent,/请先选中/);
  element('report-selection').selectionStart=3;
  element('report-selection').selectionEnd=7;
  await fire('report-note-form','submit');
  assert.match(element('web-status').textContent,/批注已保存/);
  assert.deepEqual(noteItems,['「Mock」：只阅读，不外发']);
  await fire('report-notes-read');
  assert.deepEqual(noteItems,['「Mock」：只阅读，不外发']);
  const transferNote=buttons.get('批注 1：放入 Mock 草稿');
  assert.ok(transferNote);
  const beforeNoteDraft=db.webTasks(who,'','all').length,startsBeforeDraft=driver.starts;
  element('web-prompt').value='Keep existing text';
  await transferNote({preventDefault(){}});
  assert.equal(element('web-prompt').value,'Keep existing text');
  assert.match(element('web-status').textContent,/没有复制/);
  element('web-prompt').value='';
  await transferNote({preventDefault(){}});
  assert.match(element('web-prompt').value,/"报告摘录": "Mock"/);
  assert.match(element('web-prompt').value,/"本机批注": "只阅读，不外发"/);
  assert.equal(element('web-mode').value,'manual');
  assert.equal(db.webTasks(who,'','all').length,beforeNoteDraft);
  assert.equal(driver.starts,startsBeforeDraft);
  element('web-prompt').value='';
  const report='# 合成报告\n\n- 测试行';
  db.writeMockArtifact(who,first.id,{requestId:randomUUID(),name:'notes.md',text:report});
  await fire('artifact-list');
  const openReport=buttons.get('notes.md');assert.ok(openReport);
  await openReport({preventDefault(){}});
  assert.equal(markdownPanel.hidden,false);
  assert.equal(markdownBody.children.at(-2)?.textContent,'合成报告');
  assert.equal(markdownBody.children.at(-1)?.children[0].textContent,'测试行');
  assert.equal(element('report-selection').value,report);
  const csv='模型,值\r\n合成,=2+2';
  db.writeMockArtifact(who,first.id,{requestId:randomUUID(),name:'sheet.csv',text:csv});
  await fire('artifact-list');
  const openSheet=buttons.get('sheet.csv');assert.ok(openSheet);
  await openSheet({preventDefault(){}});
  assert.equal(csvPanel.hidden,false);
  assert.equal(markdownPanel.hidden,true);
  assert.equal(csvBody.children.at(-1)?.children[0].children[1].children[1].textContent,'=2+2');
  assert.equal(element('report-selection').value,'模型,值\n合成,=2+2');
  const longText='合成日志\n'.repeat(1100);
  db.writeMockArtifact(who,first.id,{requestId:randomUUID(),name:'large.log',text:longText});
  await fire('artifact-list');
  const openPreview=buttons.get('large.log'),openFull=buttons.get('查看完整文本：large.log');
  assert.ok(openPreview&&openFull);
  await openPreview({preventDefault(){}});
  assert.equal(element('report-note-save').disabled,true);
  assert.equal(markdownPanel.hidden,true);
  assert.equal(csvPanel.hidden,true);
  assert.deepEqual(noteItems,[]);
  await transferNote({preventDefault(){}});
  assert.equal(element('web-prompt').value,'');
  assert.notEqual(element('artifact-output').textContent,longText);
  assert.match(element('web-status').textContent,/截断/);
  await openFull({preventDefault(){}});
  assert.equal(element('artifact-output').textContent,longText);
  assert.match(element('web-status').textContent,/没有外发/);
  await openPreview({preventDefault(){}});
  const capped=element('artifact-output').textContent;
  truncateArtifact=true;
  await openFull({preventDefault(){}});
  assert.equal(element('artifact-output').textContent,capped);
  assert.match(element('web-status').textContent,/没有取得确认/);
  truncateArtifact=false;
  const artifactsBeforeSelection=db.mockArtifacts(who,first.id)?.length;
  element('diff-target').value='subset.ts';
  element('diff-before').value='old one\nkeep\nold two';
  element('diff-after').value='new one\nkeep\nnew two';
  await fire('diff-blocks-read');
  assert.match(element('web-status').textContent,/取消勾选/);
  const firstPreviewChecks=diffChecks.slice(-2);
  assert.equal(firstPreviewChecks.length,2);
  assert.ok(firstPreviewChecks.every(box=>box.checked));
  firstPreviewChecks.forEach(box=>{box.checked=false;});
  await fire('diff-form','submit');
  assert.match(element('artifact-output').textContent,/至少勾选/);
  element('diff-after').value='new one\nkeep\nnewer two';
  await fire('diff-after','input');
  await fire('diff-form','submit');
  assert.match(element('artifact-output').textContent,/重新选择/);
  assert.equal(db.mockArtifacts(who,first.id)?.length,artifactsBeforeSelection);
  await fire('diff-blocks-read');
  diffChecks.at(-2)!.checked=false;
  await fire('diff-form','submit');
  const openSubset=buttons.get('subset.diff');assert.ok(openSubset);
  await openSubset({preventDefault(){}});
  assert.match(element('artifact-output').textContent,/\+old one/);
  assert.match(element('artifact-output').textContent,/\+newer two/);
  assert.doesNotMatch(element('artifact-output').textContent,/\+new one/);
  element('diff-target').value='example.ts';
  element('diff-before').value='old test line';
  element('diff-after').value='new test line';
  await fire('diff-form','submit');
  assert.match(element('web-status').textContent,/未修改文件/);
  const openDiff=buttons.get('example.diff');assert.ok(openDiff);
  await openDiff({preventDefault(){}});
  assert.ok(element('artifact-output').textContent.includes('@@ -1,1 +1,1 @@'));
  const reviewDiff=buttons.get('审查差异：example.diff');assert.ok(reviewDiff);
  await reviewDiff({preventDefault(){}});
  assert.equal(element('diff-approve').disabled,false);
  await fire('diff-approve');
  assert.match(element('web-status').textContent,/模拟差异审查已记录/);
  assert.equal(element('diff-approve').disabled,true);
  assert.equal(element('diff-simulate').disabled,false);
  element('diff-simulate-base').value='old test line';
  await fire('diff-simulate-form','submit');
  assert.equal(element('artifact-output').textContent,'new test line');
  assert.match(element('web-status').textContent,/没有写入文件/);


  const grant=buttons.get('授权给下一个子任务：sample.txt');assert.ok(grant);
  await grant({preventDefault(){}});
  element('child-prompt').value='synthetic child';
  await fire('child-form','submit');
  const child=details();
  assert.equal(child.approval,'pending');
  assert.notEqual(child.id,first.id);
  const childAttention=await (await app.request('/v1/web/inbox',{headers:{authorization:'Bearer '+token}})).json() as {
    groups:{tasks:{id:string;child?:boolean}[]}[];
  };
  assert.ok(childAttention.groups[0].tasks.some(row=>row.id===child.id&&row.child===true));

  const inputs=await app.request('/v1/tasks/'+child.id+'/inputs',{headers:{authorization:'Bearer '+token}});
  const body=await inputs.json() as {inputs:{name:string;bytes:number}[]};
  assert.deepEqual(body.inputs.map(i=>[i.name,i.bytes]),[['sample.txt',20]]);
  assert.equal(element('artifact-output').textContent,'');
  await fire('approve');
  assert.equal(details().approval,'approved');
  await plane.tick(who,child.id);
  const grandchild=plane.spawnMockChild(who,child.id,{requestId:randomUUID(),prompt:'nested synthetic fixture'});
  assert.ok(grandchild);
  element('web-id').value=first.id;
  await fire('find-form','submit');
  const [rootNode]=topology;
  assert.equal(rootNode.children[0].attributes.get('aria-current'),'true');
  const nestedChild=rootNode.children[1].children[0];
  assert.match(nestedChild.children[0].textContent,new RegExp(child.id));
  const leaf=nestedChild.children[1].children[0].children[0];
  assert.match(leaf.textContent,new RegExp(grandchild.id+'.*待审批'));
  assert.doesNotMatch(leaf.textContent,/nested synthetic fixture|Token/);
  corruptTree=true;
  await fire('refresh');
  assert.match(element('web-status').textContent,/没有取得确认/);
  assert.equal(topology[0],rootNode);
  corruptTree=false;
  assert.ok(leaf.handler);
  await leaf.handler({preventDefault(){}});
  assert.equal(details().id,grandchild.id);
  await leaf.handler({preventDefault(){}});
  assert.equal(details().id,grandchild.id);
  element('web-id').value=child.id;
  await fire('find-form','submit');
  await fire('cancel');
  const cancelling=db.get(who,child.id);
  assert.equal(cancelling?.state,'cancel_requested');
  assert.ok(cancelling?.externalId);
  driver.finish(cancelling.externalId,'cancelled');
  await plane.tick(who,child.id);
  await fire('refresh');
  assert.equal(details().state,'cancelled');
  element('web-id').value=first.id;
  await fire('find-form','submit');
  const sibling=plane.spawnMockChild(who,first.id,{requestId:randomUUID(),prompt:'another synthetic child'});
  assert.ok(sibling);
  await fire('refresh');
  assert.equal(element('child-check').disabled,false);
  await fire('child-check');
  const rows=JSON.parse(element('child-status').textContent) as {id:string;state:string}[];
  assert.deepEqual(Object.fromEntries(rows.map(row=>[row.id,row.state])),{[child.id]:'cancelled',[sibling.id]:'queued',[grandchild.id]:'cancelled'});
  assert.match(element('web-status').textContent,/有子任务还未结束/);
  await plane.cancel(who,sibling.id);
  await fire('child-wait');
  assert.match(element('web-status').textContent,/已全部结束/);
  assert.equal(db.get(who,first.id)?.state,'running');
  fixtureTrace=true;
  await fire('refresh');
  assert.equal(element('mock-execution').hidden,false);
  const executionRecords=()=>element('execution-records').textContent;
  const rowsInPanel=executionRecords().split('\n');
  assert.equal(rowsInPanel.length,20);
  assert.match(rowsInPanel[0],/^#31 /);
  assert.match(rowsInPanel.at(-1)!,/^#50 执行 · 正在执行$/);
  assert.doesNotMatch(executionRecords(),/synthetic-forbidden-output/);
  fixtureTrace=false;
  fixtureDriver=true;
  await fire('refresh');
  assert.equal(element('mock-execution').hidden,true);
  assert.equal(executionRecords(),'');
  fixtureDriver=false;
  // Reset after the oversized trace fixture; reload only from the real cursor.
  element('web-id').value='';
  await fire('web-id','input');
  element('web-id').value=first.id;
  await fire('find-form','submit');
  const stopped=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const stoppedStream={started:stopped.resolve,release:resume.promise,signal:undefined as AbortSignal|undefined};
  blockStream=stoppedStream;
  const executionFollow=fire('execution-follow');
  await stopped.promise;
  assert.match(element('execution-status').textContent,/正在跟随/);
  assert.equal(element('execution-stop').disabled,false);
  await fire('execution-stop');
  assert.equal(stoppedStream.signal?.aborted,true);
  assert.match(element('execution-status').textContent,/未跟随/);
  assert.equal(db.get(who,first.id)?.state,'running');
  blockStream=undefined;resume.resolve();await executionFollow;
  assert.doesNotMatch(executionRecords(),/已取消|已完成/);

  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const held={started:entered.resolve,release:release.promise,signal:undefined as AbortSignal|undefined};
  blockStream=held;
  const previous=fire('wait');
  await entered.promise;
  const childButton=topology[0].children[1].children.map(row=>row.children[0])
    .find(button=>button.textContent.includes(child.id));
  assert.ok(childButton?.handler);
  const switchToChild=childButton.handler;
  await switchToChild({preventDefault(){}});
  assert.equal(held.signal?.aborted,true);
  assert.equal(details().id,child.id);
  assert.match(executionRecords(),/已取消/);
  const childRecords=executionRecords();
  assert.equal(db.get(who,first.id)?.state,'running');
  blockStream=undefined;release.resolve();
  await previous;
  assert.equal(details().id,child.id);
  assert.equal(executionRecords(),childRecords);
  assert.equal(element('stop-wait').disabled,true);

  // Keep A genuinely running and stall its stream. B must get an ID without
  // waiting for that stream, and a late response from A must not take over B.
  element('web-id').value=first.id;
  await fire('find-form','submit');
  const following=Promise.withResolvers<void>(),unblock=Promise.withResolvers<void>();
  const stalled={started:following.resolve,release:unblock.promise,signal:undefined as AbortSignal|undefined};
  blockStream=stalled;
  const followA=fire('wait');
  try{
    await following.promise;
    assert.equal(element('send').disabled,false);
    assert.equal(element('web-project').disabled,false);
    element('web-project').value='invalid/project';
    await submit('parallel intake fixture');
    assert.equal(stalled.signal?.aborted,false);
    assert.equal(details().id,first.id);
    element('web-project').value='parallel-intake';
    loseNextTrace=true;
    const second=await submit('parallel intake fixture');
    assert.notEqual(second.id,first.id);
    assert.equal(second.state,'queued');
    assert.match(element('web-status').textContent,/已接单.*不必重新提交/);
    assert.equal(element('web-id').value,second.id);
    assert.equal(element('web-task-context').textContent,'');
    assert.equal(stalled.signal?.aborted,true);
    assert.equal(db.get(who,first.id)?.state,'running');
    const intakeInbox=await recoveryInbox();
    assert.deepEqual(intakeInbox.groups[0].tasks.map(row=>row.id),[second.id]);
    assert.ok(intakeInbox.groups[1].tasks.some(row=>row.id===first.id));
    assert.ok(!intakeInbox.groups[1].tasks.some(row=>row.id===second.id));
    blockStream=undefined;unblock.resolve();
    await followA;
    assert.equal(details().id,second.id);
    await fire('find-form','submit');
    assert.equal(details().projectId,'parallel-intake');
    assert.equal(details().approval,'pending');
    await fire('reject');
    element('web-project').value='';
  }finally{
    blockStream=undefined;unblock.resolve();
    await followA;
  }
  streams=0;cursors.length=0;
  element('web-id').value=first.id;
  await fire('find-form','submit');
  const originalCursor=details().cursor as number;
  const duplicate='id: '+originalCursor+'\nevent: task\ndata: '+JSON.stringify({
    seq:originalCursor,kind:'state',state:'failed',stdout:'synthetic-duplicate-output',
  })+'\n\n';
  injectedStream=duplicate+'id: incomplete';
  finishOnStream=async()=>{
    driver.finish(running!.externalId!);
    await plane.tick(who,first.id);
  };
  await fire('wait');
  assert.equal(streams,2);
  assert.equal(cursors[0],cursors[1]);
  assert.equal(details().state,'succeeded');
  assert.match(element('execution-status').textContent,/已结束/);
  assert.equal(executionRecords().split('\n').filter(line=>line.startsWith('#'+originalCursor+' ')).length,1);
  assert.doesNotMatch(executionRecords(),/执行失败|synthetic-duplicate-output/);
  assert.match(executionRecords(),/已完成/);
  assert.match(element('web-status').textContent,/已结束/);
  assert.equal(element('stop-wait').disabled,true);
  assert.equal(element('cancel').disabled,true);
  const rejected=await submit('reject synthetic');
  assert.equal(element('task-approval').hidden,false);
  const baselinePosts=approvalPosts.length;
  for(const result of ['unauthorized','expired','changed'] as const){
    approvalCheck=result;
    await fire('reject');
    assert.equal(approvalPosts.length,baselinePosts);
    assert.match(element('web-status').textContent,result==='unauthorized'?/令牌未通过验证/:/审批已变化/);
  }
  await fire('reject');
  assert.equal(approvalPosts.length,baselinePosts+1);
  assert.equal(element('task-approval').hidden,true);
  assert.equal(details().id,rejected.id);
  assert.equal(details().approval,'rejected');
  assert.equal(details().state,'cancelled');
  const cancelled=await submit('cancel synthetic');
  await fire('cancel');
  assert.equal(details().id,cancelled.id);
  assert.equal(details().state,'cancelled');
  await fire('history');
  assert.ok(list.some(row=>row.startsWith(first.id+' · ')));
  element('history-filter').value='approval';
  await fire('history-filter','change');
  assert.equal(element('more').disabled,true);
  await fire('history');
  assert.match(element('web-status').textContent,/没有 Web 任务记录/);
  element('history-filter').value='finished';
  await fire('history-filter','change');
  await fire('history');
  assert.match(element('web-status').textContent,/已读取 Web 任务记录/);
  await fire('inbox-read');
  assert.deepEqual(inboxSections,['需要核对','后台进行中','定时巡检','巡检 0 项 · 待复核观察 0 条','已结束']);
  assert.match(element('web-status').textContent,/已更新注意力收件箱/);
  assert.equal(element('schedule-save').disabled,true);
  await fire('schedule-list');
  assert.equal(element('schedule-save').disabled,false);
  element('schedule-prompt').value='synthetic schedule';
  element('schedule-seconds').value='5';
  element('schedule-runs').value='2';
  await fire('schedule-form','submit');
  assert.match(element('web-status').textContent,/已保存只读/);
  now+=5000;
  assert.equal(db.tickMockSchedules(),1);
  await fire('schedule-list');
  const latest=buttons.get('查看上次任务');assert.ok(latest);
  await latest({preventDefault(){}});
  assert.equal(details().state,'queued');
  const stopSchedule=buttons.get('停止定时任务');assert.ok(stopSchedule);
  await fire('schedule-list');
  await stopSchedule({preventDefault(){}});
  assert.equal(db.mockSchedules(who)[0]?.state,'scheduled');
  const currentStop=buttons.get('停止定时任务');assert.ok(currentStop);
  await currentStop({preventDefault(){}});
  assert.match(element('web-status').textContent,/以后不再触发/);
  assert.equal(details().state,'queued');
  assert.equal(db.mockSchedules(who)[0]?.state,'stopped');
  now+=5000;
  assert.equal(db.tickMockSchedules(),0);
  const beforeObserve=db.receipts(who,'accepted').length;
  element('schedule-mode').value='observe';
  element('schedule-prompt').value='synthetic observation';
  await fire('schedule-form','submit');
  assert.match(element('web-status').textContent,/只生成提议/);
  now+=5000;
  assert.equal(db.tickMockSchedules(),1);
  assert.equal(db.receipts(who,'accepted').length,beforeObserve);
  const observeInbox=await (await app.request('/v1/web/inbox',{headers:{authorization:'Bearer '+token}})).json() as {
    schedules:{scheduled:number;observePending:number};
  };
  assert.deepEqual(observeInbox.schedules,{scheduled:1,observePending:1});
  await fire('schedule-list');
  const dismissProposal=buttons.get('忽略这条观察提议');
  assert.ok(dismissProposal);
  await fire('schedule-list');
  await dismissProposal({preventDefault(){}});
  assert.equal(db.mockObserveProposals(who).proposals.length,1);
  const freshDismiss=buttons.get('忽略这条观察提议');assert.ok(freshDismiss);
  await freshDismiss({preventDefault(){}});
  assert.match(element('web-status').textContent,/未执行任务/);
  assert.deepEqual(db.mockObserveProposals(who).proposals,[]);
  const beforeRouting=driver.starts;
  await fire('route-form','submit');
  assert.deepEqual(JSON.parse(element('route-output').textContent),{execution:'hosted',agentId:'preview-mock',dispatched:false});
  element('route-location').value='local';
  element('route-recovery').checked=true;
  await fire('route-form','submit');
  assert.match(element('web-status').textContent,/没有满足条件/);
  assert.equal(element('route-output').textContent,'');
  const textBefore='  中文  \r\n <片段> ';
  const beforeFastTasks=db.webTasks(who,'','all').length,beforeFastStarts=driver.starts;
  element('web-prompt').value=textBefore;
  element('composer-fast-operation').value='trim-lines';
  unsafeSettings=true;
  await fire('composer-fast-run');
  assert.match(element('web-status').textContent,/没有开启本机短文本/);
  assert.equal(element('composer-fast-output').textContent,'');
  unsafeSettings=false;
  await fire('composer-fast-run');
  assert.equal(element('composer-fast-output').textContent,'  中文\n <片段>');
  assert.equal(element('web-prompt').value,textBefore);
  assert.match(element('web-status').textContent,/没有提交任务/);
  assert.equal(db.webTasks(who,'','all').length,beforeFastTasks);
  assert.equal(driver.starts,beforeFastStarts);
  element('web-prompt').value='';await fire('web-prompt','input');
  assert.equal(element('composer-fast-output').textContent,'');
  element('fast-input').value='中文';
  await fire('fast-form','submit');
  assert.deepEqual(JSON.parse(element('route-output').textContent),{codePoints:2,lines:1,bytes:6});
  assert.match(element('web-status').textContent,/没有分配沙盒/);
  assert.equal(driver.starts,beforeRouting);
  assert.equal((await app.request('/v1/mock/workspace-risk',{method:'POST'})).status,401);
  element('risk-path').value='fixture/.ssh/path-without-reading';
  element('risk-action').value='read';
  await fire('risk-form','submit');
  assert.equal(element('risk-output').textContent,'命中受保护路径');
  assert.doesNotMatch(element('risk-output').textContent,/fixture|\.ssh/);
  assert.equal(element('risk-review-open').disabled,false);
  await fire('risk-review-open');
  const acknowledge=buttons.get('确认已知悉');assert.ok(acknowledge);
  await acknowledge({preventDefault(){}});
  assert.match(element('web-status').textContent,/没有授予执行权限/);




  const beforePlans=db.pendingWebPlans(who).length,beforePlanTasks=db.webTasks(who,'','all').length;
  element('web-mode').value='plan';
  await fire('web-mode','change');
  assert.equal(element('send').textContent,'生成待确认草案');
  element('web-project').value='project-blocked';
  element('web-prompt').value='synthetic Web plan';
  await fire('submit-form','submit');
  assert.match(element('web-status').textContent,/清除项目/);
  assert.equal(planPosts.length,0);
  element('web-project').value='';
  losePlanAck=true;
  await fire('submit-form','submit');
  assert.match(element('web-status').textContent,/没有取得确认/);
  assert.equal(db.pendingWebPlans(who).length,beforePlans+1);
  assert.equal(db.webTasks(who,'','all').length,beforePlanTasks);
  await fire('composer-fast-run');
  assert.match(element('web-status').textContent,/不会改走短文本/);
  element('web-mode').value='direct';
  await fire('web-mode','change');
  await fire('submit-form','submit');
  assert.match(element('web-status').textContent,/原提交尚未确认/);
  assert.equal(db.webTasks(who,'','all').length,beforePlanTasks);
  element('web-mode').value='plan';
  await fire('web-mode','change');
  await fire('submit-form','submit');
  assert.equal(planPosts.length,2);
  assert.equal(planPosts[0],planPosts[1]);
  assert.equal(db.pendingWebPlans(who).length,beforePlans+1);
  assert.equal(db.webTasks(who,'','all').length,beforePlanTasks);
  const planId=element('plan-id').value;
  assert.match(element('web-status').textContent,/尚未提交任何任务/);
  const planPath='/v1/mock/web-plans/'+planId;
  const planHeaders={authorization:'Bearer '+token,'content-type':'application/json'};
  const a=(await (await app.request(planPath,{headers:planHeaders})).json() as {
    plan:{revision:number;digest:string;steps:{id:string;label:string;node:string;enabled:boolean}[]};
  }).plan;
  const initialView=planViewSnapshots.at(-1);
  if(reactInbox){
    assert.equal(initialView?.editable,true);
    assert.notEqual(initialView?.rows[0]?.node,'cloud');
    initialView?.edit('inspect',{node:'cloud'});
    assert.equal(planViewSnapshots.at(-1)?.rows[0]?.node,'cloud');
    assert.equal(element('plan-confirm').disabled,true);
    assert.equal(element('plan-save').disabled,false);
    // Reload without saving: the local preview cannot submit or alter the stored revision.
    await fire('plan-lookup','submit');
    assert.equal(planViewSnapshots.at(-1)?.rows[0]?.node,a.steps[0]?.node);
    assert.equal(element('plan-save').disabled,true);
  }
  const otherTab=await app.request(planPath+'/edit',{method:'POST',headers:planHeaders,body:JSON.stringify({
    revision:a.revision,digest:a.digest,choices:a.steps.map(({label,...row},i)=>({...row,enabled:i===1})),
  })});
  assert.equal(otherTab.status,200);
  confirmRevoke=true;
  await fire('plan-confirm');
  assert.match(element('web-status').textContent,/状态已变化/);
  assert.equal(JSON.parse(element('plan-output').textContent).版本,1);
  await fire('inbox-read');
  const pendingPlanLink=buttons.get('查看待确认计划 '+planId+'（版本 2）');
  assert.ok(pendingPlanLink);
  assert.equal(JSON.parse(element('plan-output').textContent).版本,1);
  await pendingPlanLink({preventDefault(){}});
  assert.equal(JSON.parse(element('plan-output').textContent).版本,2);
  await fire('plan-confirm');
  const confirmedPlan=JSON.parse(element('plan-output').textContent);
  assert.equal(confirmedPlan.任务.length,0);
  assert.match(confirmedPlan.状态,/尚未创建 Worker/);
  await fire('plan-open-root');
  assert.equal(details().id,confirmedPlan.主任务);
  assert.equal(details().approval,'pending');
  assert.equal(element('plan-confirm').disabled,true);
  if(reactInbox){
    assert.equal(planViewSnapshots.at(-1)?.editable,false);
    initialView?.edit('inspect',{enabled:false});
    assert.equal(element('plan-save').disabled,true);
  }
  element('web-mode').value='direct';
  element('web-prompt').value='direct Web smoke @';
  await fire('web-prompt','compositionstart');
  await fire('web-prompt','input',{isComposing:true});
  await fire('web-prompt','keydown',{key:'ArrowDown',altKey:true});
  assert.equal(element('mention-picker').hidden,true);
  assert.equal(buttons.has('引用 Agent：fixture-agent'),false);
  await fire('web-prompt','compositionend');
  await fire('web-prompt','keydown',{key:'ArrowDown',altKey:true});
  assert.equal(focused,'mention-close');
  assert.equal(element('mention-picker').hidden,false);
  assert.equal(attributes.get('mention-open:aria-expanded'),'true');
  await fire('mention-picker','keydown',{key:'Escape',keyCode:229});
  assert.equal(element('mention-picker').hidden,false);
  const staleAgent=buttons.get('引用 Agent：fixture-agent');assert.ok(staleAgent);
  await fire('mention-picker','keydown',{key:'Escape'});
  assert.equal(focused,'web-prompt');
  assert.equal(element('mention-picker').hidden,true);
  assert.equal(attributes.get('mention-open:aria-expanded'),'false');
  await staleAgent({preventDefault(){}});
  assert.equal(element('web-prompt').value,'direct Web smoke @');
  assert.equal(element('agent-selected').textContent,'');
  await fire('mention-open');
  const directAgent=buttons.get('引用 Agent：fixture-agent');assert.ok(directAgent);
  await directAgent({preventDefault(){}});
  assert.match(element('agent-selected').textContent,/仅引用/);
  await fire('submit-form','submit');
  assert.equal(db.get(who,details().id)?.agentPreference,'fixture-agent');
  assert.equal(db.get(who,details().id)?.text,'direct Web smoke');
  assert.match(element('web-task-context').textContent,/@fixture-agent/);
  assert.equal(details().mode,'direct');
  assert.equal(element('child-submit').disabled,true);
  assert.match(element('detail-task').textContent,/不允许子任务/);
  element('web-mode').value='manual';
  element('web-project').value='browser-fixture';
  element('web-prompt').value='synthetic tagged task';
  await fire('submit-form','submit');
  const tagged=details();
  assert.equal(tagged.projectId,'browser-fixture');
  element('project-history-id').value='browser-fixture';
  await fire('project-history-form','submit');
  assert.match(element('web-status').textContent,/不会自动把历史加入任务/);
  assert.ok(buttons.has(tagged.id+' · queued'));
  const xlsx=new Uint8Array(sampleWorkbook());
  element('workbook-file').files=[{name:'fixture.xlsx',size:xlsx.byteLength,arrayBuffer:async()=>xlsx.buffer}];
  await fire('workbook-file','change');
  await fire('workbook-note-preview');
  assert.equal(element('workbook-notes').hidden,false,element('web-status').textContent);
  assert.equal(element('workbook-note-cell').value,'A1');
  element('workbook-note-text').value='私有模拟批注';
  await fire('workbook-note-form','submit');
  await fire('workbook-note-read');
  assert.equal(element('workbook-note-output').textContent,'A1：私有模拟批注');
  await fire('workbook-file','change');
  assert.equal(element('workbook-notes').hidden,true);
  assert.equal(element('workbook-note-output').textContent,'');
  let fileReads=0;
  const sampleBytes=new TextEncoder().encode('sample bytes not forwarded');
  element('artifact-file').files=[{name:'../capsule.txt',size:sampleBytes.byteLength,arrayBuffer:async()=>{fileReads++;return sampleBytes.buffer;}}];
  await fire('artifact-file','change');
  assert.equal(element('artifact-file-save').disabled,true);
  await fire('file-import-form','submit');
  assert.equal(fileReads,0);
  assert.equal(filePosts.length,0);
  const badBytes=Uint8Array.of(255);
  element('artifact-file').files=[{name:'capsule.txt',size:badBytes.byteLength,arrayBuffer:async()=>badBytes.buffer}];
  await fire('artifact-file','change');
  await fire('file-import-form','submit');
  assert.match(element('web-status').textContent,/没有上传/);
  assert.equal(filePosts.length,0);
  element('artifact-file').files=[{name:'capsule.txt',size:sampleBytes.byteLength,arrayBuffer:async()=>{fileReads++;return sampleBytes.buffer;}}];
  await fire('artifact-file','change');
  assert.equal(element('artifact-file-save').disabled,false);
  assert.equal(fileReads,0);
  assert.deepEqual(db.mockArtifacts(who,tagged.id),[]);
  loseFileAck=true;
  await fire('file-import-form','submit');
  assert.match(element('web-status').textContent,/没有取得确认/);
  await fire('file-import-form','submit');
  assert.match(element('web-status').textContent,/私有产物/);
  assert.equal(fileReads,2);
  assert.equal(filePosts.length,2);
  assert.equal(filePosts[0],filePosts[1]);
  assert.equal(db.mockArtifacts(who,tagged.id)?.length,1);
  assert.deepEqual(element('artifact-file').files,[]);
  const mentionEntered=Promise.withResolvers<void>(),mentionRelease=Promise.withResolvers<void>();
  const blocked={started:mentionEntered.resolve,release:mentionRelease.promise,signal:undefined as AbortSignal|undefined};
  blockMentions=blocked;
  const oldMentions=fire('mention-open');
  await mentionEntered.promise;
  element('web-project').value='another-project';
  await fire('web-project','input');
  assert.equal(blocked.signal?.aborted,true);
  assert.equal(element('mention-picker').hidden,true);
  assert.equal(element('mention-open').disabled,false);
  mentionRelease.resolve();await oldMentions;
  assert.equal(buttons.has('引用产物：capsule.txt'),false);
  assert.equal(buttons.has('引用 Agent：fixture-agent'),false);
  element('web-project').value='browser-fixture';
  element('web-prompt').value='synthetic context @';
  await fire('web-prompt','input');
  const capsule=buttons.get('引用产物：capsule.txt');assert.ok(capsule);
  await capsule({preventDefault(){}});
  const manualAgent=buttons.get('引用 Agent：fixture-agent');assert.ok(manualAgent);
  await manualAgent({preventDefault(){}});
  assert.equal(element('project-artifact-selected').textContent,'capsule.txt');
  await fire('submit-form','submit');
  assert.match(element('web-task-context').textContent,/capsule.txt/);
  assert.match(element('web-task-context').textContent,/@fixture-agent/);
  assert.equal(element('agent-selected').textContent,'');
  assert.equal(element('mention-picker').hidden,true);
  assert.doesNotMatch(db.get(who,details().id)?.text??'',/sample bytes not forwarded|artifact:\/\//);
  assert.equal(element('project-artifact-selected').textContent,'');
  element('web-project').value='';
  element('web-prompt').value='Draft must stay untouched';
  await fire('settings-open');
  await fire('settings-show-orchestration');
  assert.equal(element('settings-depth').hidden,false);
  await fire('depth-read');
  assert.equal(element('depth-value').value,'2');
  element('depth-value').value='1';
  await fire('depth-value','change');
  assert.equal(element('depth-save').disabled,false);
  await fire('depth-save');
  assert.match(element('settings-feedback').textContent,/只影响新建/);
  assert.match(element('depth-current').textContent,/最多 1 层/);
  db.setWebDepthSetting(who,2,db.webDepthSetting(who).revision);
  element('depth-value').value='2';await fire('depth-value','change');await fire('depth-save');
  assert.match(element('depth-current').textContent,/设置已变化.*重新读取/);
  assert.equal(element('depth-save').disabled,true);
  await fire('depth-read');assert.equal(element('depth-value').value,'2');
  element('depth-value').value='1';await fire('depth-value','change');await fire('depth-save');

  assert.equal(element('settings-steps').hidden,false);
  await fire('step-pool-read');
  assert.equal(element('step-pool-check').checked,true);
  element('step-pool-inspect').checked=false;
  await fire('step-pool-inspect','change');
  element('step-pool-check').checked=false;
  await fire('step-pool-check','change');
  element('step-pool-prepare').checked=false;await fire('step-pool-prepare','change');
  assert.equal(element('step-pool-save').disabled,true);
  await fire('step-pool-save');
  element('step-pool-prepare').checked=true;await fire('step-pool-prepare','change');
  await fire('step-pool-save');
  assert.match(element('step-pool-current').textContent,/1 个 Mock 模板/);
  assert.match(element('settings-feedback').textContent,/只影响新建草案/);
  db.setWebMockStepSetting(who,['inspect'],db.webMockStepSetting(who).revision);
  element('step-pool-check').checked=true;await fire('step-pool-check','change');await fire('step-pool-save');
  assert.match(element('step-pool-current').textContent,/设置已变化.*重新读取/);
  assert.equal(element('step-pool-save').disabled,true);
  await fire('step-pool-read');
  assert.equal(element('step-pool-inspect').checked,true);
  element('step-pool-inspect').checked=false;await fire('step-pool-inspect','change');
  element('step-pool-prepare').checked=true;await fire('step-pool-prepare','change');await fire('step-pool-save');
  await fire('composer-default-read');
  element('composer-default-mode').value='plan';
  await fire('composer-default-mode','change');
  await fire('composer-default-save');
  assert.match(element('settings-feedback').textContent,/当前草稿未改动/);
  assert.equal(element('web-mode').value,'manual');
  assert.equal(element('web-prompt').value,'Draft must stay untouched');
  await fire('settings-close');
  await fire('settings-open');
  await fire('settings-show-safety');
  assert.equal(element('settings-approval').hidden,false);
  assert.equal(element('settings-mock-budget').hidden,false);
  assert.equal(element('mock-budget-save').disabled,true);
  await fire('mock-budget-read');
  assert.match(element('mock-budget-output').textContent,/模拟点数/);
  assert.equal(element('mock-budget-save').disabled,true);
  assert.equal(element('mock-budget-clear').disabled,true);
  const enterBudget=async(text:string)=>{element('mock-budget-limit').value=text;await fire('mock-budget-limit','input');};
  await enterBudget('1001');assert.equal(element('mock-budget-save').disabled,true);
  await enterBudget('60');assert.equal(element('mock-budget-save').disabled,false);
  await fire('mock-budget-form','submit');
  assert.equal(JSON.parse(element('mock-budget-output').textContent).上限,60);
  assert.match(element('settings-feedback').textContent,/不会产生真实费用/);
  await enterBudget('');assert.equal(element('mock-budget-save').disabled,true);
  await fire('mock-budget-form','submit');assert.equal(hosted.budget(who).dailyLimit,60);
  hosted.setBudget(who,60,70);
  await enterBudget('0');await fire('mock-budget-form','submit');
  assert.equal(element('mock-budget-output').textContent,'');
  assert.equal(element('mock-budget-clear').disabled,true);
  assert.equal(hosted.budget(who).dailyLimit,70);
  await fire('mock-budget-read');await enterBudget('0');await fire('mock-budget-form','submit');
  assert.equal(JSON.parse(element('mock-budget-output').textContent).上限,0);
  await fire('mock-budget-clear');assert.equal(hosted.budget(who).dailyLimit,null);
  assert.equal(element('mock-budget-clear').disabled,true);
  const budgetRead=Promise.withResolvers<void>(),budgetReply=Promise.withResolvers<void>();
  blockBudget={started:budgetRead.resolve,release:budgetReply.promise};
  const staleBudget=fire('mock-budget-read');await budgetRead.promise;
  await fire('settings-close');budgetReply.resolve();await staleBudget;
  assert.equal(element('mock-budget-output').textContent,'');
  assert.equal(element('mock-budget-limit').value,'');
  await fire('settings-open');await fire('settings-show-safety');
  assert.equal(element('settings-watchdog').hidden,false);
  await fire('watchdog-read');
  assert.equal(element('watchdog-value').checked,false);
  element('watchdog-value').checked=true;
  await fire('watchdog-value','change');
  await fire('watchdog-save');
  assert.match(element('watchdog-current').textContent,/当前已开启/);
  db.setWebMockWatchdogSetting(who,false,db.webMockWatchdogSetting(who).revision);
  element('watchdog-value').checked=false;await fire('watchdog-value','change');await fire('watchdog-save');
  assert.match(element('watchdog-current').textContent,/设置已变化.*重新读取/);
  assert.equal(element('watchdog-save').disabled,true);
  await fire('watchdog-read');
  element('watchdog-value').checked=true;await fire('watchdog-value','change');await fire('watchdog-save');

  assert.match(element('settings-feedback').textContent,/只影响新任务树/);
  assert.equal(element('settings-action-budget').hidden,false);
  await fire('action-limit-read');
  assert.equal(element('action-limit-value').value,'30');
  element('action-limit-value').value='31';
  await fire('action-limit-value','input');
  assert.equal(element('action-limit-save').disabled,true);
  element('action-limit-value').value='2';
  await fire('action-limit-value','input');
  assert.equal(element('action-limit-save').disabled,false);
  await fire('action-limit-save');
  assert.match(element('action-limit-current').textContent,/最多 2 个/);
  db.setWebMockActionSetting(who,30,db.webMockActionSetting(who).revision);
  element('action-limit-value').value='3';await fire('action-limit-value','input');await fire('action-limit-save');
  assert.match(element('action-limit-current').textContent,/配额已变化.*重新读取/);
  assert.equal(element('action-limit-save').disabled,true);
  await fire('action-limit-read');
  element('action-limit-value').value='2';await fire('action-limit-value','input');await fire('action-limit-save');

  assert.match(element('settings-feedback').textContent,/只影响新任务树/);
  await fire('web-policy-read');
  assert.equal(element('web-policy-mode').value,'inherit');
  element('web-policy-mode').value='strict';
  await fire('web-policy-mode','change');
  assert.equal(element('web-policy-save').disabled,false);
  await fire('web-policy-save');
  assert.match(element('web-policy-current').textContent,/每个新任务都要审批/);
  assert.match(element('settings-feedback').textContent,/只影响以后/);
  db.setWebApprovalSetting(who,'inherit',db.webApprovalSetting(who).revision);
  element('web-policy-mode').value='inherit';await fire('web-policy-mode','change');await fire('web-policy-save');
  assert.match(element('web-policy-current').textContent,/设置已变化.*重新读取/);
  assert.equal(element('web-policy-save').disabled,true);
  await fire('web-policy-read');
  assert.match(element('web-policy-current').textContent,/沿用服务器设置/);
  element('web-policy-mode').value='strict';await fire('web-policy-mode','change');await fire('web-policy-save');
  assert.match(element('web-policy-current').textContent,/每个新任务都要审批/);
  await fire('settings-lock');
  assert.equal(settingsDialog.open,false);
  assert.equal(element('settings-feedback').textContent,'');
  assert.equal(element('web-policy-current').textContent,'');
  assert.equal(element('depth-current').textContent,'');
  assert.equal(element('step-pool-current').textContent,'');
  assert.equal(element('action-limit-current').textContent,'');
  assert.equal(element('watchdog-current').textContent,'');
  assert.equal(element('web-project').value,'');
  assert.equal(element('project-history-id').value,'');
  assert.equal(element('web-mode').value,'manual');
  assert.equal(element('plan-output').textContent,'');
  assert.equal(element('send').disabled,true);
  assert.equal(element('inspect-runtime').disabled,true);
  assert.equal(element('web-output').textContent,'');
  assert.equal(element('runtime-output').textContent,'');
  assert.equal(element('web-id').value,'');
  const foundApproval=await app.request('/v1/tasks',{
    method:'POST',headers:planHeaders,body:JSON.stringify({...WebChannelSource,messageId:randomUUID(),text:'lock approval fixture'}),
  });
  assert.equal(foundApproval.status,201);
  const {task:lockedApproval}=await foundApproval.json() as {task:{id:string}};
  element('web-token').value=token;
  await fire('unlock-form','submit');
  element('web-id').value=lockedApproval.id;
  await fire('find-form','submit');
  assert.equal(element('task-approval').hidden,false);
  const savedClick=element('approve').actions.get('click')!;
  const oldPosts=approvalPosts.length;
  const approvalEntered=Promise.withResolvers<void>(),approvalRelease=Promise.withResolvers<void>();
  blockedApprovalRead={id:lockedApproval.id,started:approvalEntered.resolve,release:approvalRelease.promise};
  const lateApproval=fire('approve');
  await approvalEntered.promise;
  await fire('lock');
  assert.equal(element('mock-execution').hidden,true);
  assert.equal(executionRecords(),'');
  approvalRelease.resolve();
  await lateApproval;
  await savedClick({preventDefault(){}});
  assert.equal(approvalPosts.length,oldPosts);
  assert.equal(element('task-approval').hidden,true);
  assert.equal(db.get(who,lockedApproval.id)?.approval?.state,'pending');
  const tasksBeforeReload=db.webTasks(who,'','all').length;
  element('web-token').value=token;
  await fire('unlock-form','submit');
  assert.equal(element('web-mode').value,'plan');
  await fire('lock');
  const enteredDefault=Promise.withResolvers<void>(),releaseDefault=Promise.withResolvers<void>();
  blockDefault={started:enteredDefault.resolve,release:releaseDefault.promise};
  element('web-token').value=token;
  const lateDefault=fire('unlock-form','submit');
  await enteredDefault.promise;
  element('web-mode').value='direct';
  await fire('web-mode','change');
  element('web-prompt').value='Keep this draft';
  releaseDefault.resolve();
  await lateDefault;
  blockDefault=undefined;
  assert.equal(element('web-mode').value,'direct');
  assert.equal(element('web-prompt').value,'Keep this draft');
  assert.equal(db.webTasks(who,'','all').length,tasksBeforeReload);
  await fire('lock');
  const inboxEntered=Promise.withResolvers<void>(),inboxRelease=Promise.withResolvers<void>();
  blockInbox={started:inboxEntered.resolve,release:inboxRelease.promise};
  element('web-token').value=token;
  const lateInbox=fire('unlock-form','submit');
  await inboxEntered.promise;
  await fire('lock');
  inboxRelease.resolve();await lateInbox;
  blockInbox=undefined;
  assert.deepEqual(inboxSections,[]);
  assert.equal(element('inbox-feedback').textContent,'');

  const initialEntered=Promise.withResolvers<void>(),initialRelease=Promise.withResolvers<void>();
  blockInbox={started:initialEntered.resolve,release:initialRelease.promise};
  element('web-token').value=token;
  const slowInitial=fire('unlock-form','submit');
  try{
    await initialEntered.promise;
    const newPlan=await app.request('/v1/mock/web-plans',{
      method:'POST',headers:planHeaders,body:JSON.stringify({prompt:'fresh inbox plan',requestId:randomUUID()}),
    });
    assert.equal(newPlan.status,201);
    const pending=(await newPlan.json() as {plan:{id:string}}).plan.id;
    await fire('inbox-read');
    assert.ok(buttons.has('查看待确认计划 '+pending+'（版本 1）'));
    const writes=inboxWrites;
    initialRelease.resolve();await slowInitial;
    assert.equal(inboxWrites,writes);
  }finally{
    initialRelease.resolve();await slowInitial;
  }
});

test('Web feed scopes history to owner and Web source, projects metadata, and bounds pages',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const who={tenant:'fixture',actor:'owner'},other={...who,actor:'other'};
  const plane=previewControlPlane(db,new MockDriver(),'mock');
  const app=makeApp(plane,req=>req.headers.get('authorization')==='Bearer fixture'?who:undefined);
  const seed=(owner=who,channel:'web'|'cli'='web',thread='web-console')=>plane.receive(owner,{
    channel,installation:'preview',thread,messageId:randomUUID(),text:'not displayed',
  }).task.id;
  const included=Array.from({length:31},()=>seed()).sort();
  seed(other);seed(who,'cli');seed(who,'web','separate');
  const get=(query='',authorization='Bearer fixture')=>app.request('/v1/web/tasks'+query,{headers:{authorization}});
  assert.equal((await get('','')).status,401);
  assert.equal((await get('?after=bogus')).status,400);
  const page=await get();
  assert.equal(page.headers.get('cache-control'),'no-store');
  const body=await page.json() as {tasks:{id:string;state:string;approval:null}[];nextAfter:string};
  assert.deepEqual(body.tasks,included.slice(0,30).map(id=>({id,state:'queued',approval:null})));
  const next=await (await get('?after='+body.nextAfter)).json();
  assert.deepEqual(next,{tasks:[{id:included[30],state:'queued',approval:null}],nextAfter:null});
  assert.equal((await get('?filter=unexpected')).status,400);
  db.flagCancel(who,included[30]);
  const finished=await (await get('?filter=finished')).json();
  assert.deepEqual(finished,{tasks:[{id:included[30],state:'cancelled',approval:null}],nextAfter:null});
  const active=await (await get('?filter=active')).json() as {tasks:{id:string}[];nextAfter:string|null};
  assert.deepEqual(active.tasks.map(x=>x.id),included.slice(0,30));
  assert.equal(active.nextAfter,null);
  const pending=previewControlPlane(db,new MockDriver(),'mock',()=>60_000).receive(who,{
    channel:'web',installation:'preview',thread:'web-console',messageId:randomUUID(),text:'hidden pending task',
  }).task.id;
  const approval=await (await get('?filter=approval')).json();
  assert.deepEqual(approval,{tasks:[{id:pending,state:'queued',approval:'pending'}],nextAfter:null});
  const readInbox=(token='Bearer fixture')=>app.request('/v1/web/inbox',{headers:{authorization:token}});
  assert.equal((await readInbox('')).status,401);
  const inboxResponse=await readInbox();assert.equal(inboxResponse.headers.get('cache-control'),'no-store');
  const groups=(await inboxResponse.json() as {groups:{attention:string;hasMore:boolean;tasks:{id:string;state:string;approval:string|null}[]}[]}).groups;
  assert.deepEqual(groups.map(g=>g.attention),['human_required','running','info']);
  assert.deepEqual(groups[0],{attention:'human_required',hasMore:false,tasks:[{id:pending,state:'queued',approval:'pending'}]});
  assert.equal(groups[1].hasMore,true);
  assert.deepEqual(groups[1].tasks.map(task=>task.id),included.slice(0,10));
  assert.deepEqual(groups[2].tasks,[{id:included[30],state:'cancelled',approval:null}]);
  assert.doesNotMatch(JSON.stringify(groups),/hidden pending task|not displayed/);
});

test('optional PostgreSQL Web feed uses a bound metadata-only database query',async()=>{
  const {PostgresExecutionRepository}=await import('../../helpers/server/data/postgres-execution.ts');
  const who={tenant:'team',actor:'owner'},cursor=randomUUID();
  const store=new PostgresExecutionRepository({
    async query<Row extends Record<string,unknown>>(sql:string,params:unknown[]){
      if(sql.includes('PARTITION BY priority')){
        assert.deepEqual(params,['team','owner','web','preview','web-console']);
        assert.match(sql,/position<=11 ORDER BY priority,recovering,id/);
        assert.match(sql,/LEFT JOIN rundo_recovery_delays/);
      }else{
        assert.deepEqual(params,['team','owner','web','preview','web-console',cursor,'finished']);
        assert.match(sql,/LIMIT 31/);
      }
      assert.match(sql,/tenant=\$1 AND t\.actor=\$2/);
      assert.match(sql,/rundo_task_children/);
      if(sql.includes('PARTITION BY priority'))assert.match(sql,/root\.actor=t\.actor/);
      assert.doesNotMatch(sql,/t\.text|action_digest/);
      return {rows:[] as Row[]};
    },
  });
  assert.deepEqual(await store.webTasks(who,cursor,'finished'),[]);
  assert.deepEqual(await store.webInbox(who),[]);
});

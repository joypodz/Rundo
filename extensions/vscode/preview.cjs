'use strict';
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {submitMockTask}=require('./mock-submit.cjs');
const {registerMockChat}=require('./mock-chat.cjs');
const {readMockApproval,decideMockApproval,openMockDiffReview,completeMockDiffReview,readMockCancellation,cancelMockTask}=require('./mock-approval.cjs');
const {registerContextPreview,selectionPrompt,selectionSnapshot}=require('./context-preview.cjs');
const {artifactId,decodeDiff,decodeDiffOptions,diffHtml}=require('./diff-preview.cjs');
const {readLocalToken}=require('./local-token.cjs');
const {followTask}=require('./task-follow.cjs');

const rootId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const secretKey='rundo.localPreview.token';
const tokenFormat=/^[0-9a-f]{64}$/;
const states=new Set(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']);
const approvals=new Set([null,'pending','approved','rejected','expired','withdrawn']);

function decodeTree(tree,id){
  if(!Array.isArray(tree?.nodes)||tree.nodes.length<1||tree.nodes.length>9)throw Error('Invalid task tree');
  const nodes=new Map();
  for(const row of tree.nodes){
    if(!rootId.test(row?.id)||nodes.has(row.id)||!states.has(row.state)||!approvals.has(row.approvalState)||
      !Number.isInteger(row.depth)||row.depth<0||row.depth>2||
      (row.id===id?(row.depth!==0||row.parentId!==null):(row.depth===0||!rootId.test(row.parentId))))
      throw Error('Invalid task tree');
    // Never render arbitrary server text or attach actions to task metadata.
    nodes.set(row.id,{id:row.id,parentId:row.parentId,depth:row.depth,state:row.state,approval:row.approvalState,children:[]});
  }
  if(!nodes.has(id))throw Error('Invalid task tree');
  for(const node of nodes.values()){
    if(node.id===id)continue;
    const parent=nodes.get(node.parentId);
    if(!parent||parent.depth+1!==node.depth)throw Error('Invalid task tree');
    parent.children.push(node);
  }
  return nodes.get(id);
}

function decodeTrace(trace){
  if(!Array.isArray(trace?.events)||trace.events.length>50)throw Error('Invalid task trace');
  let cursor=0;
  return trace.events.map(row=>{
    if(!Number.isSafeInteger(row?.seq)||row.seq!==cursor+1||
      !(row.kind==='approval'?row.state!==null&&approvals.has(row.state):
        (row.kind==='state'||row.kind==='snapshot')&&states.has(row.state)))throw Error('Invalid task trace');
    cursor=row.seq;
    return {seq:row.seq,kind:row.kind,state:row.state};
  });
}

function fetchMetadata(path,token,port,decode){
  if(typeof token!=='string'||!tokenFormat.test(token)||!Number.isInteger(port)||port<1||port>65535)
    return Promise.reject(Error('Invalid local preview settings'));
  return new Promise((resolve,reject)=>{
    // The host owns the connection, which never follows redirects or evaluates workspace config.
    const req=http.get({hostname:'127.0.0.1',port,path,
      signal:AbortSignal.timeout(4000),headers:{authorization:'Bearer '+token}},res=>{
      if(res.statusCode!==200){res.destroy();return reject(Error('Local preview refused task metadata'));}
      let size=0;const chunks=[];
      res.on('data',buffer=>{
        size+=buffer.length;
        if(size>16_384){res.destroy();reject(Error('Local task metadata is too large'));return;}
        chunks.push(buffer);
      });
      res.on('error',reject);
      res.on('end',()=>{
        try{resolve(decode(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))));}
        catch(error){reject(error);}
      });
    });
    req.on('error',reject);
  });
}
const taskMetadata=(id,token,port,route,decode)=>typeof id==='string'&&rootId.test(id)?
  fetchMetadata('/v1/tasks/'+id+'/'+route,token,port,body=>decode(body,id)):
  Promise.reject(Error('Invalid local task ID'));
const fetchTree=(id,token,port=8787)=>taskMetadata(id,token,port,'tree',decodeTree);
const fetchTrace=(id,token,port=8787)=>taskMetadata(id,token,port,'trace',decodeTrace);
const fetchDiffOptions=(id,token,port=8787)=>taskMetadata(id,token,port,'artifacts',decodeDiffOptions);
const fetchDiff=(ref,token,port=8787)=>{
  const id=artifactId(ref);
  if(!id)return Promise.reject(Error('Invalid local diff reference'));
  return fetchMetadata('/v1/artifacts/'+id+'/preview',token,port,body=>decodeDiff(body,ref));
};

function activatePreview(vscode,context,load=fetchTree,readTrace=fetchTrace,importToken=readLocalToken,follow=followTask,submit=submitMockTask,readCancel=readMockCancellation,cancel=cancelMockTask){
  registerContextPreview(vscode,context);
  const changes=new vscode.EventEmitter();
  let selected,rendered,traceOutput,diffPanel,revision=0,traceRevision=0,diffRevision=0,credentialRevision=0;
  let credentialWrite=Promise.resolve(),following,submission,submitDraft,chat,approval;
  const setCredential=(ticket,value)=>{
    const job=credentialWrite.catch(()=>{}).then(()=>{
      if(ticket!==credentialRevision)return;
      return value===undefined?context.secrets.delete(secretKey):context.secrets.store(secretKey,value);
    });
    credentialWrite=job;
    return job;
  };
  const view=vscode.window.createTreeView('rundo.sessions',{treeDataProvider:{
    onDidChangeTreeData:changes.event,
    getChildren:node=>node?node.children:rendered?[rendered]:[],
    getTreeItem:node=>{
      const item=new vscode.TreeItem(node.id,node.children.length?
        vscode.TreeItemCollapsibleState.Expanded:vscode.TreeItemCollapsibleState.None);
      item.id=node.id;
      item.contextValue='rundoPreviewTask';
      item.description=node.approval?node.state+' / '+node.approval:node.state;
      return item;
    },
  }});
  const closeDiff=()=>{diffPanel?.dispose();diffPanel=undefined;};
  const stopFollowing=()=>{following?.abort();following=undefined;};
  const stopSubmitting=()=>{submission?.abort();submission=undefined;submitDraft=undefined;chat?.clear();approval?.abort();};
  context.subscriptions.push({dispose:()=>{stopFollowing();stopSubmitting();closeDiff();}});
  const clear=()=>{revision++;approval?.abort();stopFollowing();rendered=undefined;traceOutput?.clear();closeDiff();changes.fire();};
  const outputFor=id=>{
    if(!traceOutput){
      traceOutput=vscode.window.createOutputChannel('Rundo Task Trace');
      context.subscriptions.push(traceOutput);
    }
    traceOutput.clear();
    traceOutput.appendLine('Local Mock task: '+id);
    return traceOutput;
  };
  const line=frame=>frame.seq+'  '+frame.kind+'  '+frame.state;
  const contains=(node,target)=>node&&(node.id===target||node.children.some(child=>contains(child,target)));
  const refresh=async()=>{
    const id=selected;if(!id)return;
    clear();const job=revision;
    try{
      const token=await context.secrets.get(secretKey);
      if(job!==revision)return;
      if(!token){await vscode.window.showInformationMessage('Rundo: set the local preview token first.');return;}
      const next=await load(id,token);
      if(job===revision){rendered=next;changes.fire();}
    }catch{
      if(job===revision)await vscode.window.showWarningMessage('Rundo could not load this task from the local preview.');
    }
  };
  const openTrace=async item=>{
    const id=item?.id??selected,job=revision,ticket=++traceRevision;
    const active=()=>job===revision&&ticket===traceRevision;
    if(!id||!contains(rendered,id)){
      await vscode.window.showInformationMessage('Rundo: open the local task tree first.');return;
    }
    stopFollowing();
    try{
      const token=await context.secrets.get(secretKey);
      if(!active()||!token)return;
      const items=await readTrace(id,token);
      if(!active())return;
      const output=outputFor(id);
      for(const frame of items)output.appendLine(line(frame));
      output.show(true);
    }catch{
      if(active())await vscode.window.showWarningMessage('Rundo could not load the local task trace.');
    }
  };
  const openFollow=async item=>{
    const id=item?.id??selected,job=revision;
    if(!id||!contains(rendered,id)){
      await vscode.window.showInformationMessage('Rundo: open the local task tree first.');return;
    }
    stopFollowing();traceRevision++;
    const controller=new AbortController();
    following=controller;
    const active=()=>job===revision&&following===controller&&!controller.signal.aborted;
    try{
      const token=await context.secrets.get(secretKey);
      if(!active()||!token)return;
      const output=outputFor(id);
      output.show(true);
      const {result}=await follow(id,token,{signal:controller.signal,onRow:row=>{
        if(active())output.appendLine(line(row));
      }});
      if(active()&&result==='limit')output.appendLine('Follow window ended. Start following again if needed.');
    }catch{
      if(active())await vscode.window.showWarningMessage('Rundo could not follow the local task.');
    }finally{if(following===controller)following=undefined;}
  };
  const openDiff=async(item,review=false)=>{
    const id=item?.id??selected,job=revision,ticket=++diffRevision;
    const active=()=>job===revision&&ticket===diffRevision;
    if(!id||!contains(rendered,id)){
      await vscode.window.showInformationMessage('Rundo: open the local task tree first.');return;
    }
    try{
      const token=await context.secrets.get(secretKey);
      if(!active()||!token)return;
      const options=await fetchDiffOptions(id,token);
      if(!active())return;
      if(!options.length){await vscode.window.showInformationMessage('No local diff artifacts for this Mock task.');return;}
      const pick=await vscode.window.showQuickPick(options,{placeHolder:'Choose a private local diff to inspect'});
      if(!active()||!pick||!options.some(option=>option.ref===pick.ref))return;
      const result=await fetchDiff(pick.ref,token);
      if(!active()||result.name!==pick.label)return;
      closeDiff();
      diffPanel=vscode.window.createWebviewPanel('rundo.localDiff','Rundo Local Diff',vscode.ViewColumn.Beside,{
        enableScripts:false,enableCommandUris:false,retainContextWhenHidden:false,localResourceRoots:[],
      });
      const panel=diffPanel;
      panel.onDidDispose(()=>{if(diffPanel===panel)diffPanel=undefined;});
      panel.webview.html=diffHtml(result);
      if(review===true&&vscode.workspace?.isTrusted===true){
        const controller=new AbortController();
        panel.onDidDispose(()=>controller.abort());
        const reviewing=()=>active()&&diffPanel===panel&&!controller.signal.aborted&&vscode.workspace.isTrusted===true;
        const candidate=await openMockDiffReview(id,artifactId(pick.ref),token,8787,controller.signal);
        if(!reviewing())return;
        if(candidate.state!=='pending'){
          await vscode.window.showInformationMessage('This Mock diff review is '+candidate.state+'. Nothing was applied.');
          return;
        }
        const approve='Approve Mock preview',reject='Reject Mock preview';
        const choice=await vscode.window.showWarningMessage('Record a decision for this displayed Mock diff?',{
          modal:true,detail:pick.label+'. This records a review only. No files will change.',
        },approve,reject);
        if(!reviewing()||(choice!==approve&&choice!==reject))return;
        const saved=await completeMockDiffReview(candidate,choice===approve?'approved':'rejected',token,8787,controller.signal);
        if(reviewing())await vscode.window.showInformationMessage('Mock diff '+saved.state+'. Nothing was applied.');
      }
    }catch{
      if(active())await vscode.window.showWarningMessage('Rundo could not open this private local diff.');
    }
  };
  const submitLocal=async(explicit,report)=>{
    if(vscode.workspace?.isTrusted!==true||submission){
      report?.({message:'Local Mock submission is unavailable right now.'});return;
    }
    const ticket=credentialRevision,view=revision;
    const controller=new AbortController();
    submission=controller;
    const current=()=>submission===controller&&!controller.signal.aborted&&credentialRevision===ticket;
    try{
      const token=await context.secrets.get(secretKey);
      if(!current())return;
      if(!token){
        const message='Rundo: set the local preview token first.';
        if(report)report({message});else await vscode.window.showInformationMessage(message);
        return;
      }
      // Submission contains only explicitly typed text. Editor selection, files
      // and diagnostics are never read or attached by this command.
      const value=explicit??await vscode.window.showInputBox({
        title:'Submit a local Mock task',prompt:'Only the text typed here is submitted. No live Agent is used.',
        validateInput:value=>value.trim()&&value.length<=12000?undefined:'Enter between 1 and 12000 characters.',
      });
      const text=value?.trim();
      if(!current()||!text||text.length>12000)return;
      if(!submitDraft||submitDraft.text!==text)submitDraft={text,requestId:randomUUID()};
      const accepted=await submit(text,submitDraft.requestId,token,8787,controller.signal);
      if(!current())return;
      if(!accepted||!rootId.test(accepted.id)||!states.has(accepted.state))throw Error('Unconfirmed admission');
      submitDraft=undefined;
      const message='Rundo Mock task accepted: '+accepted.id+' ('+accepted.state+').';
      if(report)report({message,clear:true});
      if(revision===view){selected=accepted.id;await refresh();}
      else if(!report)await vscode.window.showInformationMessage(message);
    }catch{
      if(current()){
        const message='Rundo could not confirm the local Mock task. Retry with the same text to reuse its request ID.';
        if(report)report({message});else await vscode.window.showWarningMessage(message);
      }
    }finally{if(submission===controller)submission=undefined;}
  };
  const submitWithSelection=async()=>{
    if(vscode.workspace?.isTrusted!==true||submission)return;
    const ticket=credentialRevision;
    try{
      const first=await selectionSnapshot(vscode);
      if(ticket!==credentialRevision)return;
      const task=await vscode.window.showInputBox({
        title:'Submit a local Mock task with selection',prompt:'Type the task to accompany the selected text.',
      });
      if(typeof task!=='string'||!task.trim()||ticket!==credentialRevision)return;
      const confirm=await vscode.window.showWarningMessage('Include the selected text in this local Mock task?',{
        modal:true,detail:'The text and diagnostic locations will be saved to your local Mock ledger. No live Agent or external service is called.',
      },'Submit with selection');
      if(confirm!=='Submit with selection'||ticket!==credentialRevision)return;
      const current=await selectionSnapshot(vscode);
      if(JSON.stringify(current)!==JSON.stringify(first)||ticket!==credentialRevision)return;
      await submitLocal(selectionPrompt(task,current));
    }catch{
      if(ticket===credentialRevision)await vscode.window.showWarningMessage('Rundo could not use this local selection.');
    }
  };
  const reviewMock=async item=>{
    if(vscode.workspace?.isTrusted!==true||approval)return;
    const id=item?.id??selected,job=revision,ticket=credentialRevision;
    if(!id||!contains(rendered,id))return;
    const controller=new AbortController();approval=controller;
    const active=()=>approval===controller&&!controller.signal.aborted&&job===revision&&ticket===credentialRevision;
    try{
      const token=await context.secrets.get(secretKey);
      if(!active()||!token)return;
      const gate=await readMockApproval(id,token,8787,controller.signal);
      if(!active())return;
      if(!gate){await vscode.window.showInformationMessage('This local Mock task has no pending approval.');return;}
      const approve='Approve Mock start',reject='Reject Mock start';
      const decision=await vscode.window.showWarningMessage('Review this local Mock task?',{
        modal:true,detail:'Task '+id+'. This does not approve a file change, shell command, live Agent or external service.',
      },approve,reject);
      if(!active()||(decision!==approve&&decision!==reject))return;
      await decideMockApproval(gate,decision===approve?'approve':'reject',token,8787,controller.signal);
      if(active())await refresh();
    }catch{
      if(active())await vscode.window.showWarningMessage('Rundo could not confirm the local Mock approval; refresh the task before trying again.');
    }finally{if(approval===controller)approval=undefined;}
  };
  const cancelLocal=async item=>{
    if(vscode.workspace?.isTrusted!==true||approval)return;
    const id=item?.id??selected,job=revision,ticket=credentialRevision;
    if(!id||!contains(rendered,id))return;
    const controller=new AbortController();approval=controller;
    const active=()=>approval===controller&&!controller.signal.aborted&&job===revision&&ticket===credentialRevision;
    const show=result=>vscode.window.showInformationMessage(result.state==='cancelled'?'Local Mock task is cancelled.':
      result.requested?'Cancellation requested. The task has not confirmed stopping.':'Local Mock task already ended: '+result.state+'.');
    try{
      const token=await context.secrets.get(secretKey);
      if(!active()||!token)return;
      const current=await readCancel(id,token,8787,controller.signal);
      if(!active())return;
      if(current.requested||['cancelled','succeeded','failed'].includes(current.state)){await show(current);return;}
      const answer='Request Mock cancellation';
      const choice=await vscode.window.showWarningMessage('Request cancellation for this local Mock task?',{
        modal:true,detail:'Task '+id+'. Active descendants may also stop. No live Agent or external service is contacted.',
      },answer);
      if(!active()||choice!==answer)return;
      const result=await cancel(id,token,8787,controller.signal);
      if(active()){await show(result);if(active())await refresh();}
    }catch{
      if(active())await vscode.window.showWarningMessage('Rundo could not confirm the local Mock cancellation; refresh this task.');
    }finally{if(approval===controller)approval=undefined;}
  };
  chat=registerMockChat(vscode,context,submitLocal);
  const command=(name,callback)=>vscode.commands.registerCommand('rundo.preview.'+name,callback);
  context.subscriptions.push(view,changes,
    command('configure',async()=>{
      const ticket=++credentialRevision;
      const token=await vscode.window.showInputBox({password:true,prompt:'Token generated by your local Rundo preview',
        validateInput:value=>tokenFormat.test(value)?undefined:'Expected 64 lowercase hexadecimal characters.'});
      if(!token||!tokenFormat.test(token)||ticket!==credentialRevision)return;
      stopSubmitting();await setCredential(ticket,token);
      if(ticket===credentialRevision)await refresh();
    }),
    command('importToken',async()=>{
      const ticket=++credentialRevision;
      try{
        const [file]=await vscode.window.showOpenDialog({canSelectFiles:true,canSelectFolders:false,canSelectMany:false,
          title:'Select your private Rundo local.token',filters:{'Local preview token':['token']}})??[];
        if(!file||ticket!==credentialRevision)return;
        if(file.scheme!=='file')throw Error('local file required');
        const token=await importToken(file.fsPath);
        if(typeof token!=='string'||!tokenFormat.test(token)||ticket!==credentialRevision)return;
        stopSubmitting();await setCredential(ticket,token);
        if(ticket===credentialRevision)await refresh();
      }catch{
        if(ticket===credentialRevision)await vscode.window.showWarningMessage(
          'Rundo could not import a private local token file. You can enter the token manually.');
      }
    }),
    command('open',async()=>{
      const id=await vscode.window.showInputBox({prompt:'Local Rundo task ID',
        validateInput:value=>rootId.test(value)?undefined:'Expected a Rundo task UUID.'});
      if(!id||!rootId.test(id))return;
      selected=id;await refresh();
    }),
    command('refresh',refresh),
    command('submitMock',()=>submitLocal()),
    command('submitSelection',submitWithSelection),
    command('reviewMock',reviewMock),
    command('cancelMock',cancelLocal),
    command('trace',openTrace),
    command('follow',openFollow),
    command('stopFollow',stopFollowing),
    command('diff',item=>openDiff(item)),
    command('reviewDiff',item=>openDiff(item,true)),
    command('forget',async()=>{const ticket=++credentialRevision;stopSubmitting();selected=undefined;clear();await setCredential(ticket);}));
}

module.exports={activatePreview,decodeTree,decodeTrace,fetchTree,fetchTrace,fetchDiffOptions,fetchDiff};

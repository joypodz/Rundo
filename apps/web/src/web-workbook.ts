export const webWorkbookHtml=`
<section aria-labelledby="workbook-heading"><h3 id="workbook-heading">本机 XLSX 预览</h3>
<p>仅支持不超过 32 KiB 的普通工作簿，只显示首个可见工作表的有限单元格。点击后发送到当前本机预览，不保存文件、不执行公式或调用 Agent。</p>
<form id="workbook-form" autocomplete="off">
<label for="workbook-file">选择 XLSX 文件</label>
<input id="workbook-file" type="file" accept=".xlsx" disabled required>
<button id="workbook-preview" type="submit" disabled>预览所选 XLSX</button>
<button id="workbook-note-preview" type="button" disabled>预览并为当前任务批注（SQLite Mock）</button></form>
<p id="workbook-status" aria-live="polite"></p>
<div id="workbook-cells" class="csv-scroll"></div>
<section id="workbook-notes" hidden aria-labelledby="workbook-notes-heading">
<h4 id="workbook-notes-heading">私有单元格批注</h4>
<p>仅当前任务所有者可读。批注绑定原始工作簿的指纹与可见单元格，不写入工作簿。</p>
<form id="workbook-note-form">
<label for="workbook-note-cell">单元格</label><select id="workbook-note-cell" required></select>
<label for="workbook-note-text">批注</label><textarea id="workbook-note-text" maxlength="500" rows="2" required></textarea>
<button id="workbook-note-save" type="submit" disabled>保存私有批注</button></form>
<button id="workbook-note-read" type="button" disabled>查看批注</button>
<pre id="workbook-note-output" aria-live="polite"></pre>
</section></section>`;

export const webWorkbookScript=String.raw`
const workbookFile=by('workbook-file');
const workbookCellInput=by('workbook-note-cell'),workbookNote=by('workbook-note-text');
const workbookNoteOutput=by('workbook-note-output'),workbookNotePanel=by('workbook-notes');
let workbookEpoch=0,workbookSelection,workbookNoteDraft;
function resetWorkbookView(){
  workbookEpoch++;workbookSelection=workbookNoteDraft=undefined;
  workbookNotePanel.hidden=true;
  workbookCellInput.textContent=workbookNoteOutput.textContent=workbookNote.value='';
  by('workbook-status').textContent=by('workbook-cells').textContent='';
}
function clearWorkbook(){
  workbookFile.value='';
  resetWorkbookView();
}
function selectedWorkbook(){
  if(workbookFile.files?.length!==1)return;
  const file=workbookFile.files[0];
  return typeof file?.name==='string'&&file.name.length<=128&&/\.xlsx$/i.test(file.name)&&
    Number.isSafeInteger(file.size)&&file.size>0&&file.size<=32768&&typeof file.arrayBuffer==='function'?file:undefined;
}
function workbookControls(current){
  workbookFile.disabled=!current;
  by('workbook-preview').disabled=by('workbook-note-preview').disabled=!(current&&selectedWorkbook());
  const notes=Boolean(current&&workbookSelection?.task===chosenTask());
  by('workbook-note-read').disabled=!notes;
  by('workbook-note-save').disabled=!(notes&&workbookSelection.cells.has(workbookCellInput.value));
}
workbookFile.addEventListener('change',()=>{
  resetWorkbookView();
  controls();
});
workbookCellInput.addEventListener('change',()=>{workbookNoteDraft=undefined;controls();});
function renderWorkbook(view){
  if(view?.mockOnly!==true||view.workbookSaved!==false||view.formulasEvaluated!==false||
    typeof view.sheet!=='string'||!view.sheet.length||view.sheet.length>64||typeof view.truncated!=='boolean'||
    !Array.isArray(view.rows)||view.rows.length>50)throw Error('workbook view');
  let rowNumber=0,total=0,textTotal=0;
  const eligible=new Set();
  const columns='ABCDEFGHIJKLMNOP',table=document.createElement('table'),body=document.createElement('tbody');
  table.setAttribute('aria-label','XLSX 工作表预览');
  for(const row of view.rows){
    if(!row||!Number.isInteger(row.row)||row.row<=rowNumber||row.row>50||!Array.isArray(row.cells)||row.cells.length>16)
      throw Error('workbook row');
    rowNumber=row.row;
    const known=new Map(),tr=document.createElement('tr'),label=document.createElement('th');
    label.setAttribute('scope','row');label.textContent=String(rowNumber);tr.append(label);
    for(const cell of row.cells){
      if(!cell||typeof cell.column!=='string'||!(/^[A-P]$/).test(cell.column)||known.has(cell.column)||++total>240||
        typeof cell.formula!=='boolean'||(cell.formula?cell.value!==null:
          typeof cell.value!=='string'||cell.value.length>512||(textTotal+=cell.value.length)>16000))throw Error('workbook cell');
      known.set(cell.column,cell);
      if(!cell.formula)eligible.add(cell.column+rowNumber);
    }
    for(const column of columns){
      const td=document.createElement('td'),cell=known.get(column);
      td.setAttribute('aria-label',column+rowNumber);
      td.textContent=cell?(cell.formula?'（公式未计算）':cell.value):'';tr.append(td);
    }
    body.append(tr);
  }
  table.append(body);by('workbook-cells').textContent='';by('workbook-cells').append(table);
  by('workbook-status').textContent='工作表：'+view.sheet+(view.truncated?'（仅显示部分数据）':'')+'；未保存文件或执行公式。';
  return eligible;
}
function previewSelectedWorkbook(wantsNotes){
  const file=selectedWorkbook(),id=chosenTask();
  if(!file||!id)return;
  return act(async run=>{
    resetWorkbookView();
    const epoch=workbookEpoch;
    const bytes=await file.arrayBuffer();
    if(workbookEpoch!==epoch||operation!==run||run.signal.aborted||chosenTask()!==id||selectedWorkbook()!==file||bytes.byteLength!==file.size)
      throw Error('stale workbook');
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||!['sqlite','postgres'].includes(cap.storage)||cap.driver?.id!=='preview-mock'||cap.realProviders!==false)return '当前实例未开启 XLSX Mock 预览。';
    if(wantsNotes&&(cap.storage!=='sqlite'||cap.local?.workbookNotes!==true))return '当前实例只支持 XLSX 只读预览。';
    if(workbookEpoch!==epoch||chosenTask()!==id||selectedWorkbook()!==file)throw Error('stale workbook');
    const base='/v1/mock/workbooks/'+id;
    const response=await fetch(wantsNotes?base+'/preview':'/v1/mock/workbook-preview',{method:'POST',signal:run.signal,
      redirect:'error',credentials:'omit',cache:'no-store',
      headers:{authorization:'Bearer '+token,'content-type':'application/octet-stream'},body:bytes});
    if(!response.ok)return '无法预览此 XLSX；文件没有保存。';
    const view=await response.json();
    if(workbookEpoch!==epoch||operation!==run||chosenTask()!==id||selectedWorkbook()!==file)throw Error('stale workbook');
    if(wantsNotes&&!uuid.test(view?.previewId))throw Error('workbook notes');
    const cells=renderWorkbook(view);
    if(wantsNotes&&cells.size){
      workbookSelection={task:id,previewId:view.previewId,cells,base};
      for(const cell of cells){
        const option=document.createElement('option');option.value=option.textContent=cell;workbookCellInput.append(option);
      }
      workbookCellInput.value=cells.values().next().value;workbookNotePanel.hidden=false;
    }
    return '已生成受限预览；没有保存或发送给 Agent。';
  });
}
by('workbook-form').addEventListener('submit',event=>{event.preventDefault();return previewSelectedWorkbook(false);});
by('workbook-note-preview').addEventListener('click',()=>previewSelectedWorkbook(true));
by('workbook-note-form').addEventListener('submit',event=>{
  event.preventDefault();
  const selected=workbookSelection,cell=workbookCellInput.value,note=workbookNote.value.trim();
  if(!selected||chosenTask()!==selected.task||!selected.cells.has(cell)||!note||note.length>500||note.includes('\0'))return;
  return act(async run=>{
    if(!workbookNoteDraft||workbookNoteDraft.cell!==cell||workbookNoteDraft.note!==note)
      workbookNoteDraft={requestId:crypto.randomUUID(),previewId:selected.previewId,cell,note};
    const result=await request(run,selected.base+'/notes','POST',workbookNoteDraft);
    if(workbookSelection!==selected||chosenTask()!==selected.task||typeof result?.duplicate!=='boolean')throw Error('stale note');
    workbookNoteDraft=undefined;workbookNote.value='';
    workbookNoteOutput.textContent='已保存 '+cell+' 的私有批注。';
    return '批注已保存，工作簿没有修改。';
  });
});
by('workbook-note-read').addEventListener('click',()=>{
  const selected=workbookSelection;
  if(!selected||chosenTask()!==selected.task)return;
  return act(async run=>{
    const result=await request(run,selected.base+'/notes/read','POST',{previewId:selected.previewId});
    if(workbookSelection!==selected||chosenTask()!==selected.task||!Array.isArray(result?.notes)||result.notes.length>32||
      !result.notes.every(row=>row&&selected.cells.has(row.cell)&&typeof row.note==='string'&&row.note.length<=500))
      throw Error('workbook notes');
    workbookNoteOutput.textContent=result.notes.map(row=>row.cell+'：'+row.note).join('\n')||'没有批注。';
    return '已读取当前工作簿的私有批注。';
  });
});
`;

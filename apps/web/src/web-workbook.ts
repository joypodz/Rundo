export const webWorkbookHtml=`
<section aria-labelledby="workbook-heading"><h3 id="workbook-heading">本机 XLSX 预览</h3>
<p>仅支持不超过 32 KiB 的普通工作簿，只显示首个可见工作表的有限单元格。点击后发送到当前本机预览，不保存文件、不执行公式或调用 Agent。</p>
<form id="workbook-form" autocomplete="off">
<label for="workbook-file">选择 XLSX 文件</label>
<input id="workbook-file" type="file" accept=".xlsx" disabled required>
<button id="workbook-preview" type="submit" disabled>预览所选 XLSX</button></form>
<p id="workbook-status" aria-live="polite"></p>
<div id="workbook-cells" class="csv-scroll"></div></section>`;

export const webWorkbookScript=String.raw`
const workbookFile=by('workbook-file');
function clearWorkbook(){
  workbookFile.value='';
  by('workbook-status').textContent=by('workbook-cells').textContent='';
}
function selectedWorkbook(){
  if(workbookFile.files?.length!==1)return;
  const file=workbookFile.files[0];
  return typeof file?.name==='string'&&file.name.length<=128&&/\.xlsx$/i.test(file.name)&&
    Number.isSafeInteger(file.size)&&file.size>0&&file.size<=32768&&typeof file.arrayBuffer==='function'?file:undefined;
}
function workbookControls(current){
  workbookFile.disabled=!current;
  by('workbook-preview').disabled=!(current&&selectedWorkbook());
}
workbookFile.addEventListener('change',()=>{
  by('workbook-status').textContent=by('workbook-cells').textContent='';
  controls();
});
function renderWorkbook(view){
  if(view?.mockOnly!==true||view.workbookSaved!==false||view.formulasEvaluated!==false||
    typeof view.sheet!=='string'||!view.sheet.length||view.sheet.length>64||typeof view.truncated!=='boolean'||
    !Array.isArray(view.rows)||view.rows.length>50)throw Error('workbook view');
  let rowNumber=0,total=0,textTotal=0;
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
}
by('workbook-form').addEventListener('submit',event=>{
  event.preventDefault();
  const file=selectedWorkbook(),id=chosenTask();
  if(!file||!id)return;
  return act(async run=>{
    const bytes=await file.arrayBuffer();
    if(operation!==run||run.signal.aborted||chosenTask()!==id||selectedWorkbook()!==file||bytes.byteLength!==file.size)
      throw Error('stale workbook');
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||!['sqlite','postgres'].includes(cap.storage)||cap.driver?.id!=='preview-mock'||cap.realProviders!==false)return '当前实例未开启 XLSX Mock 预览。';
    if(chosenTask()!==id||selectedWorkbook()!==file)throw Error('stale workbook');
    const response=await fetch('/v1/mock/workbook-preview',{method:'POST',signal:run.signal,
      redirect:'error',credentials:'omit',cache:'no-store',
      headers:{authorization:'Bearer '+token,'content-type':'application/octet-stream'},body:bytes});
    if(!response.ok)return '无法预览此 XLSX；文件没有保存。';
    const view=await response.json();
    if(operation!==run||chosenTask()!==id||selectedWorkbook()!==file)throw Error('stale workbook');
    renderWorkbook(view);
    return '已生成受限预览；没有保存或发送给 Agent。';
  });
});
`;

export const webCsvPreviewHtml=`
<section id="csv-preview" hidden aria-labelledby="csv-preview-heading">
<h3 id="csv-preview-heading">CSV 表格预览</h3>
<p id="csv-summary">CSV 只显示文本，不执行公式。XLSX 使用单独的本机预览。</p>
<div class="csv-scroll" id="csv-body"></div>
</section>`;

// Cells become literal text nodes. There is no workbook, HTML, URL or formula evaluation.
export const webCsvPreviewScript=String.raw`
function clearCsvPreview(){
  by('csv-preview').hidden=true;by('csv-body').textContent='';
}
function parseCsvPreview(text){
  if(text.length>8000||!text.trim())return;
  const source=text.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n');
  const rows=[];
  let row=[],cell='',cells=0,mode='start';
  function endCell(){
    if(cell.length>1000||row.length>=20||++cells>500)return false;
    row.push(cell);cell='';mode='start';return true;
  }
  function endRow(){
    if(rows.length>=100||!endCell())return false;
    rows.push(row);row=[];return true;
  }
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(mode==='quoted'){
      if(ch==='"'){
        if(source[i+1]==='"'){cell+='"';i++;}
        else mode='closed';
      }else cell+=ch;
    }else if(ch===','){
      if(!endCell())return;
    }else if(ch==='\n'){
      if(!endRow())return;
    }else if(mode==='closed')return;
    else if(ch==='"'){
      if(mode!=='start')return;
      mode='quoted';
    }else{cell+=ch;mode='plain';}
    if(cell.length>1000)return;
  }
  if(mode==='quoted')return;
  if(row.length||cell||mode!=='start'||!source.endsWith('\n'))if(!endRow())return;
  return rows.length?rows:undefined;
}
function renderCsvPreview(text,truncated){
  clearCsvPreview();
  const rows=truncated?undefined:parseCsvPreview(text);
  by('csv-preview').hidden=false;
  if(!rows){
    by('csv-summary').textContent=truncated?'内容已截断，只展示原文本，不把残缺行当成表格。':
      '表格格式无效或超出预览限制，请查看原文本。';
    return;
  }
  by('csv-summary').textContent=rows.length+' 行，仅显示文本；不计算公式。批注仍绑定原文。';
  const table=document.createElement('table'),body=document.createElement('tbody');
  table.setAttribute('aria-label','CSV 表格');
  for(const row of rows){
    const tr=document.createElement('tr');
    for(const value of row){const td=document.createElement('td');td.textContent=value;tr.append(td);}
    body.append(tr);
  }
  table.append(body);by('csv-body').append(table);
}
`;

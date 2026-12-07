export const webMarkdownPreviewHtml=`
<section id="markdown-preview" hidden aria-labelledby="markdown-preview-heading">
<h3 id="markdown-preview-heading">Markdown 阅读预览</h3>
<p>仅显示基本排版，不加载链接、图片或 HTML。批注仍绑定原文选区。</p>
<div id="markdown-body"></div>
</section>`;

// A deliberately small offline subset. Every artifact character reaches the DOM via textContent.
// In particular, no user-controlled tag, URL, HTML attribute, or Markdown extension is recognized.
export const webMarkdownPreviewScript=String.raw`
function clearMarkdownPreview(){
  by('markdown-preview').hidden=true;by('markdown-body').textContent='';
}
function renderMarkdownPreview(text){
  clearMarkdownPreview();
  const rows=text.replace(/\r\n?/g,'\n').split('\n');
  if(text.length>8000||rows.length>200||!text.trim())return;
  const body=by('markdown-body');
  const element=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node;};
  const fence=/^ {0,3}(\x60{3,}|~{3,})[^\x60~]*$/;
  const bullet=/^ {0,3}([-*+]|[0-9]{1,4}\.)\s+(.+)$/;
  const heading=/^ {0,3}(#{1,6})\s+(.+)$/;
  const quote=/^ {0,3}> ?(.*)$/;
  const hardBreak=line=>fence.test(line)||bullet.test(line)||heading.test(line)||quote.test(line);
  let i=0;
  while(i<rows.length){
    const line=rows[i++];
    if(!line.trim())continue;
    const opening=fence.exec(line);
    if(opening){
      const marker=opening[1][0],length=opening[1].length,code=[];
      while(i<rows.length){
        const close=rows[i++].trim();
        if(close.length>=length&&[...close].every(ch=>ch===marker))break;
        code.push(rows[i-1]);
      }
      const block=document.createElement('pre');block.append(element('code',code.join('\n')));body.append(block);
      continue;
    }
    const head=heading.exec(line);
    if(head){body.append(element('h'+Math.min(6,head[1].length+3),head[2]));continue;}
    const cited=quote.exec(line);
    if(cited){
      const content=[cited[1]];
      while(i<rows.length){
        const next=quote.exec(rows[i]);if(!next)break;content.push(next[1]);i++;
      }
      body.append(element('blockquote',content.join('\n')));continue;
    }
    const item=bullet.exec(line);
    if(item){
      const ordered=item[1].endsWith('.'),list=document.createElement(ordered?'ol':'ul');
      if(ordered)list.start=Number(item[1].slice(0,-1));
      list.append(element('li',item[2]));
      while(i<rows.length){
        const next=bullet.exec(rows[i]);if(!next||next[1].endsWith('.')!==ordered)break;
        list.append(element('li',next[2]));i++;
      }
      body.append(list);continue;
    }
    const paragraph=[line];
    while(i<rows.length&&rows[i].trim()&&!hardBreak(rows[i]))paragraph.push(rows[i++]);
    body.append(element('p',paragraph.join('\n')));
  }
  by('markdown-preview').hidden=false;
}
`;

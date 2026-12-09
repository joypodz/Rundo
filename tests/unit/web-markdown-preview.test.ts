import assert from 'node:assert/strict';
import {test} from 'vitest';
import vm from 'node:vm';
import {webMarkdownPreviewScript} from '../helpers/web/artifacts/markdown-preview.ts';

test('bounded Markdown reads as inert DOM nodes, with source-preserving fallback',()=>{
  const tags=new Set(['h4','h5','h6','p','blockquote','ol','ul','li','pre','code']);
  type Node={tag:string;hidden:boolean;start:number;children:Node[];textContent:string;append(node:Node):void};
  function element(tag:string):Node{
    let content='';
    return {tag,hidden:false,start:1,children:[],get textContent(){return content;},set textContent(value){content=value;this.children.length=0;},
      append(node){this.children.push(node);}};
  }
  const body=element('root'),preview=element('section');
  const run=vm.runInNewContext(webMarkdownPreviewScript+';renderMarkdownPreview',{
    by:(id:string)=>({['markdown-preview']:preview,['markdown-body']:body}[id]),
    document:{createElement(tag:string){assert.ok(tags.has(tag),tag);return element(tag);}},
  }) as (text:string)=>void;
  const source=[
    '# 测试报告',
    '这是正文 https://example.invalid/never-load',
    '<img src="https://example.invalid/never-load">',
    '',
    '- 检查第一项',
    '- [链接](https://example.invalid/never-load)',
    '7. 顺序第七项',
    '8. 顺序第八项',
    '> 引用原文',
    '```html',
    '<script>never-run</script>',
    '```',
  ].join('\r\n');
  run(source);
  assert.equal(preview.hidden,false);
  assert.deepEqual(body.children.map(node=>node.tag),['h4','p','ul','ol','blockquote','pre']);
  assert.equal(body.children[0].textContent,'测试报告');
  assert.match(body.children[1].textContent,/<img src=/);
  assert.equal(body.children[2].children[1].textContent,'[链接](https://example.invalid/never-load)');
  assert.equal(body.children[3].start,7);
  assert.equal(body.children[5].children[0].textContent,'<script>never-run</script>');
  run('单行\n'.repeat(201));
  assert.equal(preview.hidden,true);
  assert.equal(body.children.length,0);
  run('~~~\n尚未结束的截断代码');
  assert.equal(body.children[0].children[0].textContent,'尚未结束的截断代码');
  run(' ');
  assert.equal(preview.hidden,true);
  assert.equal(body.children.length,0);
});

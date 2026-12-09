import assert from 'node:assert/strict';
import {test} from 'vitest';
import vm from 'node:vm';
import {webCsvPreviewScript} from '../helpers/web/artifacts/csv-preview.ts';

test('CSV renders bounded quoted and multiline cells as inert text without executing formulas',()=>{
  type Node={tag:string;hidden:boolean;children:Node[];textContent:string;append(node:Node):void;setAttribute(name:string,value:string):void};
  const tags=new Set(['table','tbody','tr','td']);
  function node(tag:string):Node{
    let content='';
    return {tag,hidden:true,children:[],get textContent(){return content;},set textContent(value){content=value;this.children.length=0;},
      append(child){this.children.push(child);},setAttribute(){}};
  }
  const body=node('body'),preview=node('section'),status=node('p');
  const render=vm.runInNewContext(webCsvPreviewScript+';renderCsvPreview',{
    by:(id:string)=>({'csv-preview':preview,'csv-body':body,'csv-summary':status}[id]),
    document:{createElement(tag:string){assert.ok(tags.has(tag),tag);return node(tag);}},
  }) as (source:string,truncated:boolean)=>void;
  render('\ufeffname,result,remarks\r\nfixture,"=2+2","first, line\r\n""second"" line"\r\n',false);
  assert.equal(preview.hidden,false);
  assert.match(status.textContent,/2 行/);
  assert.deepEqual(body.children[0].children[0].children.map(row=>row.children.map(cell=>cell.textContent)),
    [['name','result','remarks'],['fixture','=2+2','first, line\n"second" line']]);
  for(const invalid of ['a"b,c','"unterminated','"closed"oops,y','x\n'.repeat(101),Array(22).fill('x').join(','),'x'.repeat(1001)]){
    render(invalid,false);
    assert.equal(body.children.length,0);
    assert.match(status.textContent,/格式无效或超出/);
  }
  render('name,value\nfirst,1',true);
  assert.equal(body.children.length,0);
  assert.match(status.textContent,/已截断/);
});

import {crc32,inflateRawSync} from 'node:zlib';

export const workbookMaxBytes=32*1024;
const maxPartBytes=96*1024,decoder=new TextDecoder('utf-8',{fatal:true});
const reject=()=>{throw Error('Unsupported or unsafe workbook');};
const safePart=(name:string)=>/^[a-zA-Z0-9_.\[\]/-]{1,160}$/.test(name)&&
  name.split('/').every(bit=>bit&&bit!=='.'&&bit!=='..')&&
  !/(?:^|\/)(?:externalLinks|embeddings|activeX)(?:\/|$)|vbaProject/i.test(name);

function archive(input:Buffer){
  if(input.length<22||input.length>workbookMaxBytes)reject();
  const u16=(at:number)=>input.readUInt16LE(at),u32=(at:number)=>input.readUInt32LE(at);
  const end=input.length-22;
  if(u32(end)!==0x06054b50||u16(end+4)||u16(end+6)||u16(end+20))reject();
  const count=u16(end+10),offset=u32(end+16);
  if(!count||count>48||u16(end+8)!==count||offset+u32(end+12)!==end)reject();
  const entries=new Map<string,{data:Buffer;method:number;size:number;crc:number}>();
  const spans:[number,number][]=[];
  let cursor=offset;
  for(let i=0;i<count;i++){
    if(cursor+46>end||u32(cursor)!==0x02014b50)reject();
    const flags=u16(cursor+8),method=u16(cursor+10),crc=u32(cursor+16),compressed=u32(cursor+20),size=u32(cursor+24),
      names=u16(cursor+28),extra=u16(cursor+30),comment=u16(cursor+32),disk=u16(cursor+34),local=u32(cursor+42);
    const next=cursor+46+names+extra+comment;
    if(next>end||disk||flags&~0x806||(method!==0&&method!==8)||local+30>offset||u32(local)!==0x04034b50||
      u16(local+6)!==flags||u16(local+8)!==method||u32(local+14)!==crc||
      u32(local+18)!==compressed||u32(local+22)!==size||u16(local+26)!==names||(method===0&&compressed!==size))reject();
    const name=decoder.decode(input.subarray(cursor+46,cursor+46+names)),start=local+30+names+u16(local+28);
    if(start+compressed>offset||!safePart(name)||entries.has(name)||
      !input.subarray(local+30,local+30+names).equals(input.subarray(cursor+46,cursor+46+names)))reject();
    entries.set(name,{data:input.subarray(start,start+compressed),crc,size,method});
    spans.push([local,start+compressed]);cursor=next;
  }
  spans.sort((a,b)=>a[0]-b[0]);
  if(cursor!==end||spans[0]?.[0]!==0||spans.at(-1)?.[1]!==offset||spans.some((s,i)=>i>0&&spans[i-1]![1]!==s[0]))reject();
  return (name:string)=>{
    const row=entries.get(name);
    if(!row||!row.size||row.size>maxPartBytes)throw Error('Unsupported workbook part');
    const data=row.method===0?row.data:inflateRawSync(row.data,{maxOutputLength:row.size});
    if(data.length!==row.size||crc32(data)!==row.crc)reject();
    return decoder.decode(data);
  };
}

const namePattern='[A-Za-z_][A-Za-z0-9_.:-]*';
const textEntities={amp:'&',lt:'<',gt:'>',apos:"'",quot:'"'};
function plain(text:string){
  return text.replace(/&(?:(amp|lt|gt|apos|quot|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});)?/g,(_,entity:string|undefined)=>{
    if(!entity)throw Error('Unsupported XML entity');
    if(Object.hasOwn(textEntities,entity))return textEntities[entity as keyof typeof textEntities];
    const code=entity.startsWith('#x')?Number.parseInt(entity.slice(2),16):Number(entity.slice(1));
    if(code>0x10ffff||code>=0xd800&&code<=0xdfff||code<32&&![9,10,13].includes(code))reject();
    return String.fromCodePoint(code);
  });
}
type Elem={name:string;attrs:Map<string,string>;children:Elem[];text:string};
function xml(source:string){
  // No DTD, external entities, comment/CDATA blocks, or processing instructions in this profile.
  const data=source.replace(/^<\?xml\s+version=['"]1\.0['"](?:\s+encoding=['"]UTF-8['"])?(?:\s+standalone=['"](?:yes|no)['"])?\s*\?>/i,'');
  if(/<!|<\?|[\u0000-\u0008\u000b-\u000c\u000e-\u001f]/.test(data))reject();
  const token=/<(?:[^'"<>]|"[^"<]*"|'[^'<]*')*>|[^<]+/gy;
  const node=new RegExp('^<('+namePattern+')(?=\\s|/?>)'),attributes=new RegExp('\\s+('+namePattern+')\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')','gy');
  const root:Elem={name:'',attrs:new Map(),children:[],text:''},stack=[root];
  let at=0,total=0;
  while(at<data.length){
    token.lastIndex=at;const m=token.exec(data);
    if(!m)throw Error('Malformed workbook XML');
    const value=m[0];at=token.lastIndex;
    const parent=stack.at(-1)!;
    if(value.startsWith('</')){
      if(stack.length<=1||value.slice(2,-1).trim()!==parent.name)reject();
      stack.pop();continue;
    }
    if(!value.startsWith('<')){parent.text+=plain(value);continue;}
    const open=node.exec(value);
    if(!open||++total>5000||stack.length>18)throw Error('Workbook XML limits');
    const el:Elem={name:open[1]!,attrs:new Map(),children:[],text:''};
    const self=value.endsWith('/>'),finish=self?value.length-2:value.length-1;
    let consumed=open[0].length;
    while(consumed<finish&&value.slice(consumed,finish).trim()){
      attributes.lastIndex=consumed;const attr=attributes.exec(value);
      if(!attr||el.attrs.size>=32||el.attrs.has(attr[1]!))throw Error('Malformed workbook attributes');
      el.attrs.set(attr[1]!,plain(attr[2]??attr[3]??''));consumed=attributes.lastIndex;
    }
    parent.children.push(el);if(!self)stack.push(el);
  }
  if(root.children.length!==1||root.text.trim()||stack.length!==1)reject();
  return root.children[0]!;
}
const local=(node:Elem)=>node.name.split(':').at(-1);
const kids=(node:Elem,name:string)=>node.children.filter(el=>local(el)===name);
function one(node:Elem,name:string){
  const found=kids(node,name);
  if(found.length>1)reject();
  return found[0];
}
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const bookType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const sheetText=(item:Elem)=>kids(item,'t').concat(kids(item,'r').flatMap(run=>kids(run,'t'))).map(t=>t.text).join('');
type VisibleCell={column:string;value:string|null;formula:boolean};
export function previewWorkbook(input:Buffer){
  const read=archive(input),types=xml(read('[Content_Types].xml')),book=xml(read('xl/workbook.xml'));
  const rels=xml(read('xl/_rels/workbook.xml.rels'));
  if(local(types)!=='Types'||local(book)!=='workbook'||local(rels)!=='Relationships'||
    kids(types,'Override').filter(e=>e.attrs.get('PartName')==='/xl/workbook.xml'&&e.attrs.get('ContentType')===bookType).length!==1)reject();
  const sheetList=one(book,'sheets');
  const first=sheetList&&kids(sheetList,'sheet').find(s=>!s.attrs.has('state')||s.attrs.get('state')==='visible');
  const name=first?.attrs.get('name'),relation=first?.attrs.get('r:id');
  const matches=kids(rels,'Relationship').filter(r=>r.attrs.get('Id')===relation);
  const target=matches[0]?.attrs.get('Target')?.replace(/^\/xl\//,'');
  if(!name||name.length>64||!relation||matches.length!==1||matches[0]?.attrs.has('TargetMode')||
    matches[0]?.attrs.get('Type')!==office+'worksheet'||!target||!/^worksheets\/[a-zA-Z0-9_-]+\.xml$/.test(target))throw Error('Unsupported worksheet');
  const strings=kids(rels,'Relationship').filter(r=>r.attrs.get('Type')===office+'sharedStrings');
  if(strings.length>1||(strings[0]&&(strings[0].attrs.has('TargetMode')||
    !['sharedStrings.xml','/xl/sharedStrings.xml'].includes(strings[0].attrs.get('Target')??''))))reject();
  const shared=strings.length?xml(read('xl/sharedStrings.xml')):undefined;
  if(shared&&local(shared)!=='sst')reject();
  const values=shared?kids(shared,'si').map(sheetText):[];
  const sheet=xml(read('xl/'+target)),data=one(sheet,'sheetData');
  if(!data||local(sheet)!=='worksheet')throw Error('Unsupported sheet data');
  const rows:{row:number;cells:VisibleCell[]}[]=[];
  let last=0,visible=0,totalText=0,truncated=false;
  for(const source of kids(data,'row')){
    const row=Number(source.attrs.get('r'));
    if(!Number.isSafeInteger(row)||row<=last||row>1048576)reject();
    last=row;
    if(row>50){truncated=true;break;}
    const cells:VisibleCell[]=[],columns=new Set<string>();
    for(const cell of kids(source,'c')){
      const address=/^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(cell.attrs.get('r')??'');
      if(!address||Number(address[2])!==row||columns.has(address[1]!))throw Error('Malformed cell address');
      const column=address[1]!;
      columns.add(column);
      if(!/^[A-P]$/.test(column)||visible>=240){truncated=true;continue;}
      const formula=Boolean(one(cell,'f')),type=cell.attrs.get('t'),v=one(cell,'v')?.text??'';
      let value:string|null=null;
      if(!formula){
        if(type==='s'){
          if(!/^(0|[1-9][0-9]{0,5})$/.test(v)||values[Number(v)]===undefined)reject();
          value=values[Number(v)]!;
        }else if(type==='inlineStr'){const inline=one(cell,'is');value=inline?sheetText(inline):'';}
        else if(type===undefined||['n','d','b','str','e'].includes(type))value=v;
        else reject();
      }
      if(value!==null&&(value.length>512||totalText+value.length>16000)){
        truncated=true;value=value.slice(0,Math.min(512,16000-totalText));
      }
      totalText+=value?.length??0;visible++;cells.push({column,value,formula});
    }
    if(cells.length)rows.push({row,cells});
  }
  return {mockOnly:true as const,workbookSaved:false as const,formulasEvaluated:false as const,sheet:name,rows,truncated};
}

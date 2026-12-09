import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {parse,relative,resolve,sep} from 'node:path';

const accepted=/\.(?:txt|md|diff|patch|csv|json|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|css|html)$/i;
const component=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const denied=()=>Error('工作区产物不可读取');
const maxBytes=16_384;
export type RuntimeReadArtifact=(relativePath:string)=>Promise<Readonly<{name:string;text:string}>>;

/** Read only an operator-selected regular text file inside the enrolled physical root. */
export function runtimeArtifactReader(root:string,active:()=>boolean):RuntimeReadArtifact{
  return async(input:string)=>{
    const pieces=typeof input==='string'?input.split('/'):[],last=pieces.at(-1)??'';
    if(!active()||!pieces.length||pieces.length>8||input.length>512||
      pieces.some(part=>!component.test(part)||part==='.'||part==='..')||!accepted.test(last))throw denied();
    const path=resolve(root,...pieces);
    const rel=relative(root,path);
    if(rel!==pieces.join(sep)||parse(path).base!==last||await realpath(path)!==path)throw denied();
    const before=await lstat(path,{bigint:true});
    if(!before.isFile()||before.nlink!==1n||before.size<1n||before.size>BigInt(maxBytes)||!active())throw denied();
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const opened=await file.stat({bigint:true});
      // A checked path is not enough: compare the actual file opened before reading any bytes.
      if(!active()||!opened.isFile()||opened.nlink!==1n||opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size||
        await realpath(path)!==path)throw denied();
      const bytes=Buffer.alloc(maxBytes+1);let used=0;
      while(used<bytes.length){
        const read=await file.read(bytes,used,bytes.length-used,used);
        if(!read.bytesRead)break;
        used+=read.bytesRead;
      }
      const after=await file.stat({bigint:true});
      if(used!==Number(opened.size)||after.size!==opened.size||after.mtimeNs!==opened.mtimeNs||after.ctimeNs!==opened.ctimeNs||!active())throw denied();
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used));
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw denied();
      return Object.freeze({name:last,text});
    }finally{await file.close();}
  };
}

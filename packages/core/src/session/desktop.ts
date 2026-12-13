/** Decisions for a single, explicitly paired local desktop view. No bearer, task or execution APIs. */
export const desktopPairMs=2*60_000;
export const desktopViewMs=30*60_000;
export type DesktopRequest=Readonly<{type:'status';targets?:true}|{type:'open';draft?:string;target?:string}>;
const targetKey=/^[a-f0-9]{32}$/;
export function desktopRequest(value:unknown):DesktopRequest|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value)||!('type' in value)||!Object.hasOwn(value,'type'))return;
  const keys=Object.keys(value);
  if(keys.length===1&&value.type==='status')return {type:'status'};
  if(keys.length===2&&value.type==='status'&&'targets' in value&&Object.hasOwn(value,'targets')&&value.targets===true)
    return {type:'status',targets:true};
  if(value.type!=='open')return;
  if(keys.length===1)return {type:'open'};
  if(keys.length!==2)return;
  if('target' in value&&Object.hasOwn(value,'target'))
    return typeof value.target==='string'&&targetKey.test(value.target)?{type:'open',target:value.target}:undefined;
  if(!('draft' in value)||!Object.hasOwn(value,'draft'))return;
  const text=value.draft;
  if(typeof text!=='string'||!text.isWellFormed()||!text.trim()||text.length>12000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)||
    new TextEncoder().encode(text).length>12000)return;
  return {type:'open',draft:text};
}

/** Row handles are per pairing, not task identifiers or approval capabilities.
 * Only the most recent scoped page can be navigated. Never match display prefixes. */
export function desktopTargets(randomKey:()=>string){
  let active=new Map<string,string>();
  return Object.freeze({
    capture<T>(list:(targetFor:(id:string)=>string)=>T){
      const next=new Map<string,string>(),keys=new Set<string>(active.values());
      const rows=list(id=>{
        if(!id||next.has(id)||next.size>=40)throw Error('活动列表无效');
        const prior=active.get(id),key=prior??randomKey();
        if(!targetKey.test(key)||(!prior&&keys.has(key)))throw Error('活动标识无效');
        keys.add(key);next.set(id,key);
        return key;
      });
      active=next;
      return rows;
    },
    find(key:string){
      for(const [id,handle] of active)if(handle===key)return id;
    },
    clear(){active.clear();},
  });
}

export function desktopPairing(clock:()=>number){
  let until=clock()+desktopPairMs,remaining=5,paired=false,closed=false,opened=-Infinity;
  const active=()=>{
    const now=clock();
    if(!Number.isFinite(now)||!Number.isFinite(until)||now>=until)closed=true;
    return !closed;
  };
  return {
    accept(matches:boolean){
      if(!active()||paired)return false;
      if(!matches){if(--remaining===0)closed=true;return false;}
      paired=true;until=clock()+desktopViewMs;
      return true;
    },
    allow(action:DesktopRequest){
      if(!active()||!paired)return false;
      if(action.type==='open'){
        const now=clock();
        if(now-opened<1500)return false;
        opened=now;
      }
      return true;
    },
    active,
    close(){closed=true;},
  };
}

type Choice={value:string;name:string};
type Group={groupId:string;name:string;choices:Choice[]};
type Selection={configId:string;name:string;category:'model'|'thought_level';currentValue:string;
  options:Choice[]|Group[]};
export type AcpModelOptions={source:'acp-v2-session';status:'available'|'empty'|'unavailable';options:Selection[]};

const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const key=(v:unknown):v is string=>typeof v==='string'&&v.length<=128&&
  /^[A-Za-z0-9_][A-Za-z0-9_.:@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@-]*)*$/.test(v);
const label=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=100&&
  !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
const list=(v:unknown):v is unknown[]=>Array.isArray(v)&&v.length>0&&v.length<=48;
const make=(status:AcpModelOptions['status'],options:Selection[]=[]):AcpModelOptions=>
  ({source:'acp-v2-session',status,options});
export const unavailableAcpModelOptions=()=>make('unavailable');

function readSelect(row:Record<string,unknown>,configId:string,category:Selection['category']):Selection{
  const {name,currentValue,options}=row;
  if(!label(name)||!key(currentValue)||!list(options))throw Error('invalid ACP selection');
  const seen=new Set<string>();
  const choice=(value:unknown):Choice=>{
    if(!record(value)||Object.hasOwn(value,'groupId')||!key(value.value)||!label(value.name)||
      seen.size>=48||seen.has(value.value))throw Error('invalid ACP choice');
    seen.add(value.value);
    return {value:value.value,name:value.name};
  };
  const first=options[0];
  let values:Selection['options'];
  if(record(first)&&Object.hasOwn(first,'groupId')){
    const groups=new Set<string>();
    values=options.map(value=>{
      if(!record(value)||Object.hasOwn(value,'value')||!key(value.groupId)||!label(value.name)||
        !list(value.options)||groups.has(value.groupId))throw Error('invalid ACP group');
      groups.add(value.groupId);
      return {groupId:value.groupId,name:value.name,choices:value.options.map(choice)};
    });
  }else values=options.map(choice);
  if(!seen.has(currentValue))throw Error('current ACP value is missing');
  return {configId,name,category,currentValue,options:values};
}

/** Read-only, version-specific presentation. Never treats a label or an unknown category as an instruction. */
export function projectAcpV2ModelOptions(raw:unknown,setup:boolean):AcpModelOptions{
  if(raw===undefined&&setup)return make('empty');
  if(!Array.isArray(raw)||raw.length>16)return unavailableAcpModelOptions();
  const ids=new Set<string>(),options:Selection[]=[];
  try{
    for(const row of raw){
      if(!record(row)||!key(row.configId)||ids.has(row.configId))return unavailableAcpModelOptions();
      ids.add(row.configId);
      // Ignore unknown/boolean/speed/etc., never guess based on an identifier or label.
      if(row.type==='select'&&(row.category==='model'||row.category==='thought_level'))
        options.push(readSelect(row,row.configId,row.category));
    }
    return make(options.length?'available':'empty',options);
  }catch{return unavailableAcpModelOptions();}
}

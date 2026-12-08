import type {AcpModelOptions} from './acp-v2-options.ts';

export type AcpModelChoice={category:'model'|'thought_level';configId:string;value:string};

/** A write candidate must exist in the same validated session catalog. Labels are never IDs. */
export function permittedAcpModelChoice(catalog:AcpModelOptions,input:AcpModelChoice){
  if(catalog.status!=='available')return undefined;
  const option=catalog.options.find(row=>row.configId===input.configId&&row.category===input.category);
  if(!option)return undefined;
  const present=option.options.some(row=>'choices' in row?
    row.choices.some(choice=>choice.value===input.value):row.value===input.value);
  return present?option:undefined;
}

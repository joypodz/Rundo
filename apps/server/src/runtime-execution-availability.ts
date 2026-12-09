import type {Principal} from '@rundo/protocol';

export type LocalExecutionAvailable=(owner:Principal)=>boolean;
type Availability='registered'|'no_executor'|'unknown';

/** This assesses only the selected local execution path, not a device's remote lease or its online status. */
export function localExecutionStatus(check:LocalExecutionAvailable|undefined,owner:Principal):Availability|undefined{
  if(!check)return;
  try{
    const result=check(owner);
    return result===true?'registered':result===false?'no_executor':'unknown';
  }catch{return 'unknown';}
}

export function canStartLocalExecution(check:LocalExecutionAvailable|undefined,owner:Principal){
  // Older and hosted paths do not advertise this signal. Keep their existing admission checks.
  const status=localExecutionStatus(check,owner);
  return status===undefined||status==='registered';
}

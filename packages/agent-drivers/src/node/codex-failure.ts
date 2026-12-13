type RecordValue=Record<string,unknown>;
const fields=(value:unknown):RecordValue|undefined=>
  value&&typeof value==='object'&&!Array.isArray(value)?value as RecordValue:undefined;
function air(meta:unknown){return fields(fields(fields(meta)?.jetbrains)?.air);}
const capability='sessionFailure';

export function codexFailureClientMeta(){
  return {jetbrains:{air:{version:1,capabilities:[capability]}}};
}
export function codexFailureWasNegotiated(meta:unknown){
  const value=air(meta),list=value?.capabilities;
  return value?.version===1&&Array.isArray(list)&&list.length<=32&&list.includes(capability);
}

/** The standard bridge reports a transient retry in session_info_update.
 * Never interpret diagnostic text or treat it as a terminal outcome. */
export function isCodexRetry(meta:unknown){
  return fields(fields(fields(meta)?.codex)?.error)?.willRetry===true;
}

/** Codex AIR v1 maps only rate-limit/429 terminal failures to limit + retry.
 * Never interpret error text, warning records, context budgets or policy refusals. */
export function isConfirmedCodexRateLimit(meta:unknown){
  const value=air(meta),failure=fields(value?.sessionFailure),actions=failure?.actions;
  return value?.version===1&&failure?.severity==='error'&&failure.category==='limit'&&
    Number.isSafeInteger(failure.revision)&&Number(failure.revision)>0&&
    typeof failure.id==='string'&&/^[A-Za-z0-9:_.-]{1,128}$/.test(failure.id)&&
    Array.isArray(actions)&&actions.length===1&&actions[0]==='retry';
}

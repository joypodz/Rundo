import type {RunState} from '@rundo/protocol';

export type ActivityLane='attention'|'running'|'history';
export type ActivityCursor=Readonly<{lane:number;expires:number;id:string}>;
export type ActivityRow=Readonly<{
  state:RunState;id:string;cancelPending:number;lane:number;expires:number;created:number|null;subject?:string|null;
  handoff?:boolean|number;child?:boolean|number;
  attention:'task'|'plan'|'read'|'followup'|null;
}>;

export function activityParts(lane:ActivityLane,cursor?:ActivityCursor){
  const lanes=lane==='history'?[3]:lane==='running'?[0,2]:[0,1];
  return lanes.filter(part=>!cursor||part>=cursor.lane);
}

/** Numeric coordinates into the exact approved text. Character counts work
 * in both SQLite and UTF-8 PostgreSQL. Preserve only the first user line,
 * excluding injected rule prefixes and explicitly attached reference data. */
export function webSubjectRange(prompt:string,request:string,bodyLength:number){
  if(!Number.isSafeInteger(bodyLength)||bodyLength<1||bodyLength>request.length||
    !prompt.endsWith(request)||!prompt.isWellFormed()||prompt.includes('\0'))return;
  const first=request.slice(0,bodyLength).split(/[\r\n\u2028\u2029]/u,1)[0];
  if(!first||!first.isWellFormed())return;
  return {start:Array.from(prompt.slice(0,prompt.length-request.length)).length+1,size:Math.min(42,Array.from(first).length)};
}

export function activityPage(rows:ActivityRow[],lane:ActivityLane,titles:boolean){
  const last=rows[39];
  return {
    items:rows.slice(0,40).map(row=>({id:row.id,state:row.state,attention:row.attention,lane,cancellationRequested:Boolean(row.cancelPending),
      ...(row.handoff?{handoff:true}:{}),...(row.child?{child:true}:{}),
      ...(Number.isSafeInteger(row.created)?{createdAt:row.created}:{}),
      ...(titles&&row.subject?{title:row.subject.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,' ').trim()}:{}),
    })),
    ...(rows.length>40&&last?{next:{lane:last.lane,expires:last.expires,id:last.id}}:{})
  };
}

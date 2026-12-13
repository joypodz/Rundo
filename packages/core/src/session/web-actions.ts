type Contribution=Readonly<{id:string}&(
  {type:'draft';text:string;alsoIn?:'task.input';preference?:{choices:readonly {suffix:string}[]}}|
  {type:'activity';lane:'attention'|'running'|'history'})>;
/** Entry points share this resolver. It returns only a navigation target or candidate
 * text, never a task, approval, execution, markup, URL, callback or permission. */
export function resolveWebAction(enabled:boolean,action:Contribution,choice:number,placement?:'task.input'){
  if(!enabled||!Number.isSafeInteger(choice)||choice<0)return;
  if(placement!==undefined&&(placement!=='task.input'||action.type!=='draft'||action.alsoIn!==placement))return;
  if(action.type==='activity')return choice===0?{type:'activity' as const,lane:action.lane}:undefined;
  if(action.type!=='draft')return;
  const suffix=action.preference?action.preference.choices[choice]?.suffix:choice===0?'':undefined;
  if(suffix===undefined)return;
  const text=action.text+(suffix?'\n'+suffix:'');
  if(!text.trim()||new TextEncoder().encode(text).length>(placement?3000:8192))return;
  return {type:'draft' as const,text,...(placement?{placement}:{})};
}

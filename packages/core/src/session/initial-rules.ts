/** Reserved settings namespace, intentionally not a valid enrolled workspace ID. */
export const ownerGlobalRuleScope='@global';
type Rule=Readonly<{body:string}>;

/** Compose only at intake, before hashing the first turn for approval. No workspace writes. */
export function initialPromptWithRules(request:string,global:readonly Rule[],workspace:readonly Rule[]){
  if(!global.length&&!workspace.length)return request;
  const section=(label:string,rules:readonly Rule[])=>rules.length?label+'\n'+JSON.stringify(rules.map(({body})=>body))+'\n\n':'';
  // Put invariant owner rules first, omit storage IDs and timestamps, and keep untrusted
  // reference snapshots in the request segment. None of this expands the actual grant.
  return section('全局规则（用户保存；不会授予权限）：',global)+
    section('项目规则（用户保存；不会授予权限）：',workspace)+
    '当前任务（以下任务要求优先于已保存的偏好）：\n'+request;
}

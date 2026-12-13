/** Reserved settings namespace, intentionally not a valid enrolled workspace ID. */
export const ownerGlobalRuleScope='@global';
type Rule=Readonly<{body:string}>;
export const firstTurnLimit=12_000;
const bytes=(text:string)=>new TextEncoder().encode(text).byteLength;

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

/** Only aggregate sizes travel to the composer. JSON escaping, separators and
 * headers count toward the limit just as they do in the approved snapshot. */
export function firstTurnBudget(global:readonly Rule[],project:readonly Rule[]){
  const reserved=bytes(initialPromptWithRules('',global,project));
  return {global:global.length,project:project.length,reserved,limit:firstTurnLimit,remaining:Math.max(0,firstTurnLimit-reserved)};
}
export class PromptBudgetExceeded extends Error{
  readonly budget:ReturnType<typeof firstTurnBudget>;
  constructor(budget:ReturnType<typeof firstTurnBudget>){
    super('任务与首轮规则合计超过字节上限');
    this.budget=budget;
  }
}
/** Use only after idempotency lookup, inside the intake transaction. */
export function checkedInitialPrompt(request:string,global:readonly Rule[],project:readonly Rule[]){
  const value=initialPromptWithRules(request,global,project);
  if(bytes(value)>firstTurnLimit)throw new PromptBudgetExceeded(firstTurnBudget(global,project));
  return value;
}

import {z} from 'zod';

export const webPackageId=z.string().regex(/^[a-z][a-z0-9-]{0,15}\.[a-z][a-z0-9-]{0,31}$/)
  .refine(id=>!id.startsWith('rundo.')).describe('作者.包名。rundo. 为宿主保留前缀。');
const key=z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);
const title=(n:number)=>z.string().min(1).max(n).refine(s=>s===s.trim()&&!/[\p{C}\p{Zl}\p{Zp}<>]/u.test(s));
const draft=(max:number)=>z.string().max(max).refine(s=>s.isWellFormed()&&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s));
const preference=z.strictObject({
  label:title(22),
  choices:z.array(z.strictObject({label:title(20),suffix:draft(240)})).min(2).max(6)
    .refine(rows=>new Set(rows.map(row=>row.label)).size===rows.length)
});
const identity={id:key,label:title(16)};
// A contribution has no access to layout, navigation targets or live data.
// The host owns the optional personal checklist and its persistence.
const webPage=z.strictObject({
  description:title(160),
  checklist:z.array(title(72)).min(1).max(8).refine(items=>new Set(items).size===items.length)
    .describe('个人清单，每项文字唯一。只分享文字，不分享勾选状态。').optional(),
});
export const webAction=z.discriminatedUnion('type',[
  z.strictObject({...identity,type:z.literal('draft'),text:draft(1800).refine(s=>!!s.trim()),preference:preference.optional(),
    alsoIn:z.literal('task.input').describe('也能填入补充说明，每种组合最多 3,000 个 UTF-8 字节。').optional()}).refine(action=>!action.alsoIn||
      (action.preference?.choices??[{suffix:''}]).every(({suffix})=>
        new TextEncoder().encode(action.text+(suffix?'\n'+suffix:'')).length<=3000),{path:['alsoIn']})
    .describe('填入可编辑的草稿，不会直接发送。'),
  z.strictObject({...identity,type:z.literal('activity'),lane:z.enum(['attention','running','history'])}),
]);
/** Inert data only. This contract does not admit JavaScript, URLs, process entrypoints,
 * HTML or command names in the host's privileged namespace. */
export const webExtensionV1=z.strictObject({
  schemaVersion:z.literal(1),id:webPackageId,title:title(30),
  version:z.string().regex(/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/),
  page:webPage.optional(),
  actions:z.array(webAction).min(1).max(4).refine(rows=>new Set(rows.map(row=>row.id)).size===rows.length)
    .describe('每个操作的 id 在本包中唯一。只有草稿和查看活动两类操作。'),
}).refine(value=>new TextEncoder().encode(JSON.stringify(value)).length<=8192)
  .describe('Rundo Web IM 扩展 v1。规范化 JSON 最多 8,192 个 UTF-8 字节。编辑器只校验结构，安装前须通过本机完整检查。');
export type WebExtensionV1=z.infer<typeof webExtensionV1>;

/** Shared by the local authoring CLI and authenticated install response. Zod
 * issue messages and unrecognized keys can contain user input. Return neither. */
const knownFields=new Set(['id','title','schemaVersion','version','page','description','checklist',
  'actions','type','label','text','preference','choices','suffix','lane','alsoIn']);
export function webManifestProblem(issue:z.core.$ZodIssue){
  const parts=issue.path[0]==='manifest'?issue.path.slice(1):issue.path;
  let field='manifest';
  for(const part of parts){
    if(typeof part==='string'&&knownFields.has(part))field+='.'+part;
    else if(typeof part==='number'&&Number.isSafeInteger(part)&&part>=0&&part<=8192)field+='['+part+']';
    else break;
  }
  const key=parts.at(-1);
  const reason=()=>{
    if(issue.code==='unrecognized_keys')return '只保留此位置支持的字段。';
    if(issue.code==='too_big')return '超出上限 '+issue.maximum+'。';
    if(issue.code==='too_small')return '未达到下限 '+issue.minimum+'。';
    if(issue.code==='invalid_type')return '缺少必填内容或类型不正确。';
    if(key==='id')return parts.length===1?'请使用作者.包名，不能以 rundo. 开头。':'操作 ID 要用小写字母开头，最多 24 个字符。';
    if(key==='type')return '只支持 draft 和 activity。';
    if(key==='lane')return '请选择 attention、running 或 history。';
    if(key==='schemaVersion')return '当前仅支持数字 1。';
    if(key==='version')return '请填写三段数字版本，例如 1.0.0。';
    if(key==='alsoIn')return issue.code==='custom'?'补充说明与每一种后缀组合都不能超过 3,000 字节。':'此处仅支持 task.input。';
    if(key==='actions')return '操作 ID 不能重复。';
    if(key==='checklist')return '个人清单的各项不能重复。';
    if(key==='choices')return '偏好的选项名称不能重复。';
    if(key==='text'||key==='suffix')return '请检查空白、控制字符和文字方向标记。';
    if(issue.code==='custom'&&!parts.length)return '清单不能超过 8,192 字节。';
    return '请检查首尾空白、控制字符和尖括号。';
  };
  return {field,reason:reason()};
}
const revision=z.string().regex(/^[a-f0-9]{64}$/);
const ref={revision,id:webPackageId};
export const webExtensionCommand=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('install'),revision,manifest:webExtensionV1}),
  z.strictObject({op:z.literal('enabled'),...ref,enabled:z.boolean()}),
  z.strictObject({op:z.literal('remove'),...ref}),
  z.strictObject({op:z.literal('pin'),...ref,pinned:z.boolean()}),
  z.strictObject({op:z.literal('check'),...ref,checked:z.array(z.boolean()).min(1).max(8)}),
  z.strictObject({op:z.literal('choose'),...ref,action:key,index:z.number().int().min(0).max(5)}),
  z.strictObject({op:z.literal('invoke'),...ref,action:key,placement:z.literal('task.input').optional()}),
]);
export type WebExtensionCommand=z.infer<typeof webExtensionCommand>;

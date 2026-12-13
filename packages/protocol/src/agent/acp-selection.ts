import {z} from 'zod';

// Wire identifiers, not translated captions or positions in a particular menu.
const id=z.string().min(1).max(128).regex(/^[A-Za-z0-9_][A-Za-z0-9_.:@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@-]*)*$/);
const setting=z.strictObject({configId:id,value:id}).readonly();
export const acpPermission=z.enum(['ask','auto','full']);
export const AcpSelectionV1=z.strictObject({
  v:z.literal(1),
  configurationRevision:z.string().length(64).regex(/^[a-f0-9]+$/),
  model:setting.optional(),effort:setting.optional(),permission:acpPermission.optional(),fast:z.boolean().optional(),
}).refine(item=>item.model?(item.effort===undefined||item.model.configId!==item.effort.configId)&&
  (!item.permission||item.model.configId!=='mode'&&item.effort?.configId!=='mode')&&
  (item.fast===undefined||item.model.configId!=='fast-mode'&&item.effort?.configId!=='fast-mode'):
  !!item.permission&&item.effort===undefined&&item.fast===undefined).readonly();
export type AcpSelectionV1=z.infer<typeof AcpSelectionV1>;

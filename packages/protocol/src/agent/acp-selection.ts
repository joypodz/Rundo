import {z} from 'zod';

// Wire identifiers, not translated captions or positions in a particular menu.
const id=z.string().min(1).max(128).regex(/^[A-Za-z0-9_][A-Za-z0-9_.:@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@-]*)*$/);
const setting=z.strictObject({configId:id,value:id}).readonly();
export const AcpSelectionV1=z.strictObject({
  v:z.literal(1),
  configurationRevision:z.string().length(64).regex(/^[a-f0-9]+$/),
  model:setting,effort:setting.optional(),
}).refine(item=>item.effort===undefined||item.model.configId!==item.effort.configId).readonly();
export type AcpSelectionV1=z.infer<typeof AcpSelectionV1>;

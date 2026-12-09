import {z} from 'zod';

/** Only an administrator-selected workspace address may appear in the card. */
export const RuntimeStatusCardUrl=z.string().max(512).refine(value=>{
  const url=URL.parse(value);
  return Boolean(url&&url.protocol==='https:'&&url.hostname&&!url.username&&!url.password&&
    /^[A-Za-z0-9/._~-]*$/.test(url.pathname)&&!/[?#\\@\s]/.test(value)&&
    (value===url.href||value+'/'===url.href));
},'状态卡片需要不含凭据、查询参数或锚点的 HTTPS 工作台地址');

// Development-only resolver for source and built browser rehearsal assets.
import {agentChatHtml as chatHtml,agentChatScript as chatScript} from '../../../apps/web/src/workspace/assets.ts';

export * from './workspace.ts';
export {agentChatCss} from '../../../apps/web/src/workspace/assets.ts';

const previewChatSurface={
  assetBase:'/chat',
  workspacePath:'/__test/workspace',
  taskPath:'/v1/tasks',
  listPath:'/v1/web/tasks?filter=all',
  authorizationPrefix:'Bearer ',
  runtimeDetails:false,
  badge:'Mock 演练',
  tokenLabel:'本次演练的预览令牌',
  connectionLabel:'本机演练',
  note:'问答是本机操作助手，不调用模型。委派后只会运行 Mock 任务。',
  executorName:'合成驱动',
  executorStatus:'演练只运行 Mock，没有真实模型或推理档位。',
  source:{channel:'web',installation:'preview',thread:'web-console'},
} as const;
export const agentChatHtml=()=>chatHtml(previewChatSurface);
export const agentChatScript=()=>chatScript(previewChatSurface);

export function builtPreviewAssets(){
  const entry=new URL('./dist/workspace.js',import.meta.url);
  return {
    assets:import(entry.href) as Promise<typeof import('./workspace.ts')>,
    inbox:new URL('./dist/web-inbox.js',import.meta.url),
    theme:new URL('./dist/web-theme.css',import.meta.url),
  };
}

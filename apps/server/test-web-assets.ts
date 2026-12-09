// Development-only resolver for the legacy browser rehearsal.
export * from '@rundo/web/assets';
export {agentChatHtml,agentChatCss,agentChatScript} from '@rundo/web/runtime-assets';

// Resolve the workspace's existing public asset subpaths from the declaring package.
export function builtPreviewAssets(){
  const entry='@rundo/web/built-assets';
  return {
    assets:import(entry) as Promise<typeof import('@rundo/web/assets')>,
    inbox:new URL(import.meta.resolve('@rundo/web/built-inbox')),
    theme:new URL(import.meta.resolve('@rundo/web/built-theme')),
  };
}

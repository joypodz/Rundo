import {AgentManifest} from './manifest.ts';

export const BuiltinAgentNames=['qoder','codex','claude-code'] as const;
export type BuiltinAgentName=typeof BuiltinAgentNames[number];

const native={
  authSchema:{authType:'native-login',fields:[]},
  version:'0.1.0',driver:'acp',runtime:'local',
  // Listed capabilities do not imply verification against an installed peer.
  capabilities:{tags:['coding'],supportsSteer:false,costTier:'medium'},
};
const npm=(packageName:string)=>({manager:'npm',packageName});
const pnpm=(packageName:string)=>({manager:'pnpm',packageName});
const brew=(packageName:string)=>({manager:'brew',packageName});
const catalog={
  qoder:{
    ...native,name:'qoder',displayName:'Qoder',entry:'qoder --acp',
    executable:'qoder',argv:['--acp'],
    installRecipes:[npm('@qoder-ai/qodercli'),pnpm('@qoder-ai/qodercli')],
  },
  codex:{
    ...native,name:'codex',displayName:'Codex',entry:'codex-acp',
    executable:'codex-acp',argv:[],
    // The official Codex ACP package supplies the adapter binary, not just the Codex CLI.
    installRecipes:[npm('@agentclientprotocol/codex-acp'),pnpm('@agentclientprotocol/codex-acp'),brew('codex-acp')],
  },
  'claude-code':{
    ...native,name:'claude-code',displayName:'Claude Code',entry:'claude-agent-acp',
    executable:'claude-agent-acp',argv:[],
    installRecipes:[npm('@agentclientprotocol/claude-agent-acp'),pnpm('@agentclientprotocol/claude-agent-acp')],
  },
};
export function builtinAgent(name:string){
  if(!BuiltinAgentNames.some(candidate=>candidate===name))return;
  const {executable,argv,...manifest}=catalog[name as BuiltinAgentName];
  const parsed=AgentManifest.parse(manifest);
  if(parsed.driver!=='acp')throw Error('Invalid local Agent catalog');
  return {manifest:parsed,executable,argv:[...argv]};
}

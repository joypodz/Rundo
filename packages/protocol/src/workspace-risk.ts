import {z} from 'zod';

const action=z.enum(['inspect','read','write','remove']);
const path=z.string().min(1).max(1024);
export const MockWorkspaceRiskRequest=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('file'),action,path}),
  z.strictObject({kind:z.literal('process'),program:z.string().min(1).max(90),
    args:z.array(z.string().max(300)).max(20)}),
  z.strictObject({kind:z.literal('shell'),command:z.string().min(1).max(1024)}),
]);
const sealedNames=new Set(['.git','.ssh','.aws','.gnupg','.config','.kube','.codex','.agents','.netrc','.npmrc','.pypirc']);
export function protectedWorkspaceSegment(name:string){
  const lower=name.normalize('NFKC').toLowerCase();
  return sealedNames.has(lower)||lower==='.env'||lower.startsWith('.env.')||lower.startsWith('.rundo')||
    /^[.](?:bashrc|bash_profile|zprofile|zshrc|zshenv|profile|gitconfig)$/.test(lower);
}
const closed=(reason:string)=>({decision:'blocked' as const,risk:'high' as const,reason,requiresReview:true});
const disabled=(reason:string)=>({decision:'blocked' as const,risk:'review' as const,reason,requiresReview:true});

/** Diagnostic projection only. The Markdown/card or this verdict can never grant file, shell or process authority. */
export function assessMockWorkspaceRisk(raw:unknown){
  const input=MockWorkspaceRiskRequest.parse(raw);
  const verdict=()=>{
    if(input.kind==='file'){
      const parts=input.path.normalize('NFKC').split('/');
      if(parts.some(part=>!part||part==='.'||part==='..'||/[\\:\x00-\x1f]/.test(part)))return closed('invalid-workspace-path');
      if(parts.some(protectedWorkspaceSegment))return closed('protected-workspace-path');
      if(input.action==='remove')return closed('destructive-operation');
      if(input.action==='write')return disabled('write-disabled');
      return {decision:'metadata-only' as const,risk:'low' as const,reason:'canonical-path-check-required',requiresReview:false};
    }
    if(input.kind==='process'){
      const name=input.program.normalize('NFKC').split(/[\\/]/).at(-1)?.toLowerCase();
      if(name==='sudo'||name==='doas'||name==='su')return closed('privilege-escalation');
      if(['rm','unlink','rmdir','del'].includes(name??''))return closed('destructive-operation');
      if(['sh','bash','zsh','fish','dash','powershell','cmd'].includes(name??''))return closed('shell-disabled');
      return disabled('process-execution-disabled');
    }
    const command=input.command.normalize('NFKC');
    if(/\b(?:curl|wget)\b[^\r\n]*\|[^\r\n]*\b(?:bash|sh|zsh)\b/i.test(command))
      return closed('download-and-execute');
    if(/\b(?:sudo|doas|su)\b/i.test(command))return closed('privilege-escalation');
    if(/\brm\b\s+-[a-z]*[rf]/i.test(command))return closed('destructive-operation');
    return closed('shell-disabled');
  };
  return {...verdict(),mockOnly:true as const,executed:false as const};
}

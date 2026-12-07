export const stagingChecks=['linux-isolation','editor-host','agent-command'] as const;
export type StagingCheck=typeof stagingChecks[number];
export type IsolationProbe='not-linux'|'not-installed'|'blocked'|'no-op-passed';

type Evidence={
  linuxIsolation:IsolationProbe;
  editor:{desktopDetected:boolean;displayDetected:boolean};
  agentCommands:ReadonlyArray<{found:boolean}>;
};
export const usage='Usage: node scripts/staging-readiness.ts [--require linux-isolation|editor-host|agent-command]...';

export function parseStagingArgs(args:readonly string[]){
  if(args.length===1&&args[0]==='--help')return {help:true,required:[]} as const;
  const required=new Set<StagingCheck>();
  for(let i=0;i<args.length;i+=2){
    if(args[i]!=='--require')throw Error(usage);
    const flag=stagingChecks.find(check=>check===args[i+1]);
    if(!flag)throw Error(usage);
    required.add(flag);
  }
  return {help:false,required:[...required]} as const;
}

/** Reports only prerequisite observations. Even all passes authorize no actual run. */
export function evaluateStaging(evidence:Evidence,required:readonly StagingCheck[]){
  const checks={
    'linux-isolation':{passed:evidence.linuxIsolation==='no-op-passed',observation:evidence.linuxIsolation},
    'editor-host':{passed:evidence.editor.desktopDetected&&evidence.editor.displayDetected,
      observation:!evidence.editor.desktopDetected?'editor-not-detected':
        !evidence.editor.displayDetected?'display-not-detected':'editor-and-display-detected'},
    'agent-command':{passed:evidence.agentCommands.some(agent=>agent.found),
      observation:evidence.agentCommands.some(agent=>agent.found)?'command-detected':'command-not-detected'},
  };
  const missingRequired=required.filter(check=>!checks[check].passed);
  return {checks,required,missingRequired,requiredPrerequisitesMet:missingRequired.length===0};
}

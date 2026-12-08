import {isAbsolute} from 'node:path';

export const stagingChecks=['linux-isolation','editor-host','editor-display-ipc','agent-command'] as const;
export type StagingCheck=typeof stagingChecks[number];
export type IsolationProbe='not-linux'|'not-installed'|'blocked'|'no-op-passed';

export type DisplayIpcProbe='not-linux'|'private-unix-available'|'private-unix-blocked'|'not-checked';
type Evidence={
  linuxIsolation:IsolationProbe;
  editor:{desktopDetected:boolean;displayDetected:boolean;ipc?:DisplayIpcProbe};
  agentCommands:ReadonlyArray<{found:boolean}>;
};
export const usage='Usage: node scripts/staging-readiness.ts [--require linux-isolation|editor-host|editor-display-ipc|agent-command]... [--editor-executable /absolute/path]';

export function parseStagingArgs(args:readonly string[]){
  if(args.length===1&&args[0]==='--help')return {help:true,required:[]} as const;
  const required=new Set<StagingCheck>();
  let editorExecutable:string|undefined;
  for(let i=0;i<args.length;i+=2){
    const name=args[i],value=args[i+1];
    if(name==='--require'){
      const flag=stagingChecks.find(check=>check===value);
      if(!flag)throw Error(usage);
      required.add(flag);
    }else if(name==='--editor-executable'){
      if(editorExecutable||!value||!isAbsolute(value)||value.length>4096||/[\x00-\x1f\x7f]/.test(value))throw Error(usage);
      editorExecutable=value;
    }else throw Error(usage);
  }
  return {help:false,required:[...required],...(editorExecutable&&{editorExecutable})} as const;
}

/** Reports only prerequisite observations. Even all passes authorize no actual run. */
export function evaluateStaging(evidence:Evidence,required:readonly StagingCheck[]){
  const checks={
    'linux-isolation':{passed:evidence.linuxIsolation==='no-op-passed',observation:evidence.linuxIsolation},
    'editor-host':{passed:evidence.editor.desktopDetected&&evidence.editor.displayDetected,
      observation:!evidence.editor.desktopDetected?'editor-not-detected':
        !evidence.editor.displayDetected?'display-not-detected':'editor-and-display-detected'},
    'editor-display-ipc':{passed:evidence.editor.ipc==='private-unix-available',
      observation:evidence.editor.ipc??'not-checked'},
    'agent-command':{passed:evidence.agentCommands.some(agent=>agent.found),
      observation:evidence.agentCommands.some(agent=>agent.found)?'command-detected':'command-not-detected'},
  };
  const missingRequired=required.filter(check=>!checks[check].passed);
  return {checks,required,missingRequired,requiredPrerequisitesMet:missingRequired.length===0};
}

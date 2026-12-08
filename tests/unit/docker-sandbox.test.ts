import {expect,it,vi} from 'vitest';
import {LocalDockerSandbox,type DockerTransport} from '../../packages/agent-drivers/src/node/docker-sandbox.ts';

const id='a'.repeat(64),image='sha256:'+'b'.repeat(64);
const owner={tenant:'fixture',actor:'owner',leaseId:'lease-one'};
const ok=(stdout='',code=0)=>({code,stdout:Buffer.from(stdout),stderr:Buffer.alloc(0)});
function fixture(){
  let volumes='null',failRemove=false,badRun=false;
  const transport=vi.fn<DockerTransport>(async args=>{
    if(args[0]==='image')return ok(volumes);
    if(args[0]==='run')return ok(badRun?'invalid':id+'\n');
    if(args[0]==='rm'&&failRemove)return ok('',1);
    return args[0]==='exec'?ok('fixture output'):ok();
  });
  const approve=vi.fn((scope,operation,ref)=>scope.actor===owner.actor&&operation==='status'&&ref==='approval-one');
  const provider=new LocalDockerSandbox({image,operations:{
    status:{argv:['/usr/bin/fixture','--status'],mutating:false},
    change:{argv:['/usr/bin/fixture','--change'],mutating:true},
  },approve},transport);
  return {provider,transport,approve,volumes:(value:string)=>{volumes=value;},failRemove:(value:boolean)=>{failRemove=value;},
    badRun:(value:boolean)=>{badRun=value;}};
}

it('allows only a pinned local image with no mounts, network or auto-pull; resumes only for the exact lease',async()=>{
  const {provider,transport,approve}=fixture();
  const sandbox=await provider.create(owner,{mode:'read-only',ttlMs:9000});
  const [args]=transport.mock.calls[1]!;
  expect(args).toEqual(expect.arrayContaining(['--rm','--pull=never','--network=none','--read-only','--no-healthcheck',
    '--cap-drop=ALL','--security-opt=no-new-privileges','--user=65534:65534',image]));
  expect(args).not.toEqual(expect.arrayContaining(['--tmpfs']));
  expect(args).not.toEqual(expect.arrayContaining(['--privileged']));
  await expect(sandbox.exec({operation:'status'})).rejects.toThrow();
  await expect(sandbox.exec({operation:'change',approvalRef:'approval-one'})).rejects.toThrow();
  expect(approve).not.toHaveBeenCalled();
  expect(await sandbox.exec({operation:'status',approvalRef:'approval-one'})).toEqual({
    exitCode:0,stdout:'fixture output',stderr:'',mockOnly:false,
  });
  await expect(sandbox.writeFile('report.txt',Buffer.from('fixture'))).rejects.toThrow();
  await sandbox.pause();
  await expect(provider.resume({...owner,actor:'wrong'},sandbox.id)).rejects.toThrow();
  const resumed=await provider.resume(owner,sandbox.id);
  await expect(sandbox.exec({operation:'status',approvalRef:'approval-one'})).rejects.toThrow();
  await expect(sandbox.destroy()).rejects.toThrow();
  await resumed.destroy();
  expect(transport.mock.lastCall?.[0]).toEqual(['rm','-f',id]);
});

it('can only write to the private writable tmpfs and fences a failed deletion until retried',async()=>{
  const {provider,transport,failRemove}=fixture();
  const sandbox=await provider.create(owner,{mode:'writable',ttlMs:30_000});
  const [args]=transport.mock.calls[1]!;
  expect(args).toEqual(expect.arrayContaining(['--tmpfs','/work:rw,noexec,nosuid,nodev,size=64k,mode=0700,uid=65534,gid=65534']));
  await expect(sandbox.readFile('../outside')).rejects.toThrow();
  await sandbox.writeFile('report.txt',Buffer.from('data'));
  expect(transport.mock.lastCall?.[0].slice(-2)).toEqual(['write','report.txt']);
  expect(Buffer.from(transport.mock.lastCall?.[1].stdin??[]).toString()).toBe('data');
  failRemove(true);
  await expect(sandbox.destroy()).rejects.toThrow();
  await expect(provider.create(owner,{mode:'writable',ttlMs:30_000})).rejects.toThrow();
  failRemove(false);await sandbox.destroy();
});

it('never starts an image with declared volumes, nor trusts invalid process output as a container ID',async()=>{
  const {provider,transport,volumes,badRun}=fixture();
  volumes('{"/escape":{}}');
  await expect(provider.create(owner,{mode:'read-only',ttlMs:1000})).rejects.toThrow();
  expect(transport.mock.calls.map(([args])=>args[0])).toEqual(['image']);
  volumes('null');badRun(true);
  await expect(provider.create(owner,{mode:'read-only',ttlMs:1000})).rejects.toThrow();
  expect(transport.mock.lastCall?.[0]).toEqual(['rm','-f',expect.stringMatching(/^rundo-sbx-[a-f0-9-]{36}$/)]);
});

it('auto-cleans expired leases through the exact container without reopening a handle',async()=>{
  vi.useFakeTimers();
  const {provider,transport}=fixture();
  try{
    const sandbox=await provider.create(owner,{mode:'writable',ttlMs:500});
    await vi.advanceTimersByTimeAsync(501);
    expect(transport.mock.lastCall?.[0]).toEqual(['rm','-f',id]);
    await expect(sandbox.readFile('report.txt')).rejects.toThrow();
    await expect(provider.resume(owner,sandbox.id)).rejects.toThrow();
  }finally{vi.useRealTimers();}
});

it.skipIf(process.platform!=='linux')('supplies fixed argv to the local Docker CLI without reaching a daemon',async()=>{
  const {mkdtemp,realpath,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createLocalDockerSandbox}=await import('../../packages/agent-drivers/src/node/docker-sandbox.ts');
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-docker-cli-fixture-')));
  const executable=join(dir,'docker-fixture');
  try{
    const node=await realpath(process.execPath);
    // An inert CLI fixture, used to exercise spawn without installing or contacting Docker.
    const source='#!'+node+'\n'+`
      const [flag,address,command,...args]=process.argv.slice(2);
      if(flag!=='--host'||address!=='unix:///var/run/docker.sock'||process.env.PATH)process.exit(7);
      if(command==='image')process.stdout.write('null');
      else if(command==='run'&&args.includes('--pull=never')&&args.includes('--network=none'))process.stdout.write('${id}');
      else if(command==='exec'&&args[0]==='${id}'&&args[1]==='/usr/bin/fixture')process.stdout.write('local CLI fixture');
      else if(command!=='rm')process.exit(9);`;
    await writeFile(executable,source,{mode:0o700,flag:'wx'});
    const provider=await createLocalDockerSandbox({image,operations:{status:{argv:['/usr/bin/fixture'],mutating:false}},
      approve:()=>true},executable);
    const sandbox=await provider.create(owner,{mode:'read-only',ttlMs:9000});
    expect((await sandbox.exec({operation:'status',approvalRef:'one'})).stdout).toBe('local CLI fixture');
    await sandbox.destroy();
  }finally{await rm(dir,{recursive:true,force:true});}
});

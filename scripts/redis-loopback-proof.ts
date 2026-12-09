import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {constants} from 'node:fs';
import {access,lstat,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {WebChannelSource} from '../tests/helpers/protocol/preview.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../tests/helpers/server/data/index.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeProtocolFixture} from '../tests/helpers/server/legacy-preview/protocol-fixture.ts';
import {createRedisIngress} from '../apps/server/src/bus/redis-ingress.ts';
import {createRedisTaskWake} from '../apps/server/src/bus/redis-task-wake.ts';

const usage='用法：node scripts/redis-loopback-proof.ts --isolated-synthetic --redis /绝对/redis-server [--library-root /绝对/已验证依赖目录]';
const safe=(s:string|undefined):s is string=>Boolean(s&&isAbsolute(s)&&!/[\x00-\x20\x7f:]/.test(s));
async function localPort(){
  const listener=createServer().listen(0,'127.0.0.1');await once(listener,'listening');
  const port=(listener.address() as {port:number}).port;
  await new Promise<void>(resolve=>listener.close(()=>resolve()));
  return port;
}
type BrokerClient={
  isOpen:boolean;connect():Promise<void>;destroy():void;ping():Promise<string>;
  subscribe(topic:string,cb:(message:string)=>void):Promise<void>;
  sendCommand(words:string[]):Promise<unknown>;on(event:string,cb:()=>void):void;
};
async function run(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){console.log(usage);return;}
  if(![3,5].includes(args.length)||args[0]!=='--isolated-synthetic'||args[1]!=='--redis'||!safe(args[2])||
    (args.length===5&&(args[3]!=='--library-root'||!safe(args[4]))))throw Error(usage);
  if(process.platform!=='linux'||process.getuid?.()===0)throw Error('仅在已授权的非 root Linux 云环境运行。');
  const binary=await realpath(args[2]).catch(()=>undefined);
  if(!binary||binary!==args[2]||!(await lstat(binary)).isFile())throw Error('找不到已核对的 Redis 可执行文件。');
  await access(binary,constants.X_OK).catch(()=>{throw Error('Redis 不可执行。');});
  const libs=args[4]?await realpath(args[4]).catch(()=>undefined):undefined;
  if(args[4]&&(!libs||libs!==args[4]||!(await lstat(libs)).isDirectory()))throw Error('无效的已核对依赖目录。');
  const require=createRequire(new URL('../apps/server/package.json',import.meta.url));
  const {createClient}=require('@redis/client') as {createClient(options:object):BrokerClient};
  const root=await mkdtemp(join(tmpdir(),'rundo-redis-proof-'));
  const port=await localPort(),password=randomBytes(32).toString('hex');
  const url='redis://:'+password+'@127.0.0.1:'+port,namespace='proof-'+randomBytes(8).toString('hex');
  const channel='rundo:task-wake:v1:'+namespace,file=join(root,'ledger.sqlite');
  const cfg=join(root,'redis.conf');
  let child:ChildProcess|undefined,finished:Promise<void>|undefined,db:Ledger|undefined,phase='默认与隔离';
  const client=()=>{
    const conn=createClient({url,disableOfflineQueue:true,maintNotifications:'disabled',
      socket:{connectTimeout:400,reconnectStrategy:false}});
    conn.on('error',()=>{});
    return conn;
  };
  const redisClients=new Set<BrokerClient>();
  const open=async()=>{const next=client();redisClients.add(next);await next.connect();return next;};
  const closeClients=()=>{for(const conn of redisClients)if(conn.isOpen)conn.destroy();redisClients.clear();};
  const begin=async()=>{
    child=spawn(binary,[cfg],{argv0:'redis-server',env:{PATH:'/usr/bin:/bin',HOME:root,LANG:'C.UTF-8',
      ...(libs?{LD_LIBRARY_PATH:libs}:{})},cwd:root,stdio:'ignore'});
    finished=new Promise(resolve=>{child!.once('exit',()=>resolve());child!.once('error',()=>resolve());});
    const deadline=Date.now()+5_000;
    while(child.exitCode===null&&child.signalCode===null&&Date.now()<deadline){
      const probe=client();
      try{await probe.connect();if(await probe.ping()==='PONG')return;}
      catch{/* Start may still be in progress. */}
      finally{if(probe.isOpen)probe.destroy();}
      await delay(30);
    }
    throw Error('Redis 回环未就绪');
  };
  const stop=async()=>{
    closeClients();
    if(!child||!finished||child.exitCode!==null||child.signalCode!==null)return;
    child.kill('SIGTERM');
    const forced=setTimeout(()=>child?.kill('SIGKILL'),1600);
    try{await finished;}finally{clearTimeout(forced);}
  };
  const wake=createRedisTaskWake({RUNDO_REDIS_EVENTS_URL:url,RUNDO_REDIS_EVENTS_NAMESPACE:namespace})!;
  const ingress=createRedisIngress({RUNDO_REDIS_INGRESS_URL:url,RUNDO_REDIS_INGRESS_NAMESPACE:namespace})!;
  const who={tenant:'redis-proof',actor:'owner'},driver=new MockDriver();
  let clock=1000;
  const key=randomBytes(32).toString('hex');
  const signing=createHmac('sha256',Buffer.from(key,'hex')).update('rundo/fixture/slack/v1').digest('hex');
  const stamp=String(Math.floor(Date.now()/1000));
  const slackBody=JSON.stringify({type:'event_callback',team_id:'TFIXTURE',api_app_id:'AFIXTURE',event_id:randomUUID().replaceAll('-',''),
    event:{type:'app_mention',user:'UFIXTURE',channel:'CFIXTURE',ts:stamp+'.000002',thread_ts:stamp+'.000001',text:'<@UBOTFIXTURE> hidden fixture input'}});
  const signature='v0='+createHmac('sha256',signing).update('v0:'+stamp+':').update(slackBody).digest('hex');
  const session=()=>{
    const ledger=new Ledger(file,()=>clock);db=ledger;
    const plane=new ControlPlane(ledger,driver,'preview-mock');
    const protocol=makeProtocolFixture((scope,owner,event)=>ingress.run(scope,event,()=>plane.receiveExternal(scope,owner,event,()=>true)),key);
    const app=makeApp(plane,req=>{
      const bearer=req.headers.get('authorization');
      return bearer==='Fixture'?who:bearer==='Other'?{...who,actor:'other'}:undefined;
    },undefined,undefined,undefined,false,protocol,false,false,undefined,undefined,undefined,false,undefined,undefined,wake);
    return {app,plane,ledger};
  };
  try{
    assert.equal(createRedisTaskWake({}),undefined);
    assert.equal(createRedisIngress({}),undefined);
    await writeFile(cfg,[
      'bind 127.0.0.1','port '+port,'requirepass '+password,'protected-mode yes','daemonize no',
      'save ""','appendonly no','maxclients 32','dir '+root,'logfile ""','',
    ].join('\n'),{flag:'wx',mode:0o600});
    phase='真实 Redis 固定提示';
    await begin();
    const listener=await open(),commands=await open(),hint=Promise.withResolvers<string>();
    const banner=await commands.sendCommand(['INFO','server']);
    const version=typeof banner==='string'?/^redis_version:(\d+\.\d+\.\d+)\r?$/m.exec(banner)?.[1]:undefined;
    assert.ok(version);
    await listener.subscribe(channel,body=>hint.resolve(body));
    const a=session();
    const nextTask=(label:string)=>a.plane.receive(who,{...WebChannelSource,messageId:randomUUID(),text:label}).task;
    const first=nextTask('do not publish this simulated content');
    const running=await a.plane.tick(who,first.id);assert.equal(running?.state,'running');
    const endpoint='/v1/tasks/'+first.id+'/events';
    const startStream=()=>a.app.request(endpoint+'?cadence=live',{headers:{authorization:'Fixture','Last-Event-ID':'3'}});
    assert.equal((await a.app.request(endpoint,{headers:{authorization:'Other'}})).status,404);
    const stream=await startStream();assert.equal(stream.status,200);
    const body=stream.text();
    const subscribed=async(conn:BrokerClient,count:number)=>{
      const deadline=Date.now()+3800;
      while(Date.now()<deadline){
        const value=await conn.sendCommand(['PUBSUB','NUMSUB',channel]);
        if(Array.isArray(value)&&Number(value[1])>=count)return;
        await delay(30);
      }
      throw Error('状态提示未订阅');
    };
    await subscribed(commands,2);
    wake.notify();
    assert.equal(await Promise.race([hint.promise,delay(1800).then(()=>null)]),'1');
    phase='Redis 停止时的 SQL 游标与独立接单门禁';
    await stop();
    const post=()=>a.app.request('/v1/mock/channels/slack',{method:'POST',body:slackBody,headers:{
      authorization:'Fixture','content-type':'application/json','x-slack-request-timestamp':stamp,'x-slack-signature':signature,
    }});
    const down=await post();assert.equal(down.status,503);assert.equal(down.headers.get('retry-after'),'1');
    driver.finish(running!.externalId!);clock+=1000;await a.plane.tick(who,first.id);
    const seen=await body;
    assert.match(seen,/event: terminal/);
    assert.deepEqual([...seen.matchAll(/^id: (\d+)$/gm)].map(match=>match[1]),['4']);
    assert.doesNotMatch(seen,/do not publish|redis-proof/);
    phase='Redis 重启、队列恢复与不重复回放';
    await begin();
    const coordination=await post();assert.equal(coordination.status,201);
    const accepted=await coordination.json() as {id:string};
    assert.deepEqual(await (await post()).json(),{id:accepted.id,duplicate:true});
    const admin=await open();
    const second=nextTask('second private marker');
    const secondRunning=await a.plane.tick(who,second.id);assert.equal(secondRunning?.state,'running');
    const secondFeed=(await a.app.request('/v1/tasks/'+second.id+'/events?cadence=live',{
      headers:{authorization:'Fixture','Last-Event-ID':'3'},
    })).text();
    await subscribed(admin,1);
    for(let i=0;i<3;i++)await admin.sendCommand(['PUBLISH',channel,'1']);
    driver.finish(secondRunning!.externalId!);clock+=1000;await a.plane.tick(who,second.id);
    for(let i=0;i<3;i++)await admin.sendCommand(['PUBLISH',channel,'1']);
    const replay=await secondFeed;
    assert.deepEqual([...replay.matchAll(/^id: (\d+)$/gm)].map(match=>match[1]),['4']);
    assert.match(replay,/event: terminal/);
    assert.doesNotMatch(replay,/second private marker/);
    a.ledger.close();db=undefined;
    const restarted=session();
    const durable=await (await restarted.app.request(endpoint,{headers:{authorization:'Fixture','Last-Event-ID':'3'}})).text();
    assert.deepEqual([...durable.matchAll(/^id: (\d+)$/gm)].map(match=>match[1]),['4']);
    assert.match(durable,/event: terminal/);
    console.log('真实 Redis '+version+' 回环通过：固定提示、实际停止与重连、SQLite 原游标续读无重复，以及独立验签接单故障与幂等。');
  }catch{throw Error('Redis 回环验收未通过：'+phase+'。');}
  finally{
    wake.close();ingress.close();db?.close();
    try{await stop();}finally{await rm(root,{recursive:true,force:true});}
  }
}
try{await run();}
catch(error){console.error(error instanceof Error?error.message:'Redis 验收失败');process.exitCode=1;}

import {randomBytes,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {SyntheticTunnelReplay,type TunnelScope} from '../../tests/helpers/tunnel/synthetic-tunnel-replay.ts';

const scope:TunnelScope={tenant:'synthetic-tenant',actor:'fixture-owner',nodeId:'fixture-node',leaseId:'fixture-lease'};
const ttl=180_000,maxClients=2,maxBody=192;

export async function startSyntheticTunnelStream(){
  const authorization='Bearer '+randomBytes(24).toString('hex');
  const secret=Buffer.from(authorization);
  const clients=new Map<ServerResponse,number>();
  const store=new SyntheticTunnelReplay(scope,0,ttl,3);
  let now=0,host='';

  function responseCode(kind:string){
    if(kind==='expired')return 410;
    if(kind==='invalid')return 400;
    if(kind==='scope')return 404;
    return 409;
  }

  function deliver(res:ServerResponse){
    const cursor=clients.get(res);
    if(cursor===undefined)return;
    const value=store.read(scope,now,cursor);
    if(value.kind!=='ok'){
      clients.delete(res);
      res.end('event: closed\ndata: '+JSON.stringify({reason:value.kind})+'\n\n');
      return;
    }
    for(const row of value.frames){
      if(!res.write('id: '+row.seq+'\nevent: mock_status\ndata: '+JSON.stringify({status:row.status})+'\n\n')){
        // This proof never accumulates a per-connection backlog. Reconnect from the last consumed event.
        clients.delete(res);res.destroy();return;
      }
      clients.set(res,row.seq);
    }
  }

  function check(req:IncomingMessage,res:ServerResponse){
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||Object.keys(req.headers).some(
      key=>key==='origin'||key==='forwarded'||key.startsWith('x-forwarded-'),
    )){res.writeHead(403).end();return false;}
    const offered=Buffer.from(req.headers.authorization??'');
    if(offered.length!==secret.length||!timingSafeEqual(offered,secret)){res.writeHead(401).end();return false;}
    return true;
  }

  const server=createServer(async(req,res)=>{
    if(!check(req,res))return;
    if(req.method==='GET'&&req.url==='/fixture/stream/'+scope.leaseId){
      const after=req.headers['last-event-id']??'0';
      if(typeof after!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(after)){res.writeHead(400).end();return;}
      const cursor=Number(after),parsed=store.read(scope,now,cursor);
      if(parsed.kind!=='ok'){res.writeHead(responseCode(parsed.kind)).end(parsed.kind);return;}
      if(clients.size>=maxClients){res.writeHead(429).end();return;}
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','x-accel-buffering':'no'});
      clients.set(res,cursor);res.once('close',()=>{clients.delete(res);});
      res.write(': fixture-ready\n\n');
      deliver(res);
      return;
    }
    if(req.method==='POST'&&req.url==='/fixture/events/'+scope.leaseId){
      if(req.headers['content-type']!=='application/json'){res.writeHead(415).end();return;}
      if(Number(req.headers['content-length']??0)>maxBody){res.writeHead(413,{connection:'close'}).end();return;}
      const chunks:Buffer[]=[];
      let bytes=0;
      try{
        for await(const raw of req){
          const chunk=Buffer.from(raw);
          bytes+=chunk.length;
          if(bytes>maxBody){res.writeHead(413).end();return;}
          chunks.push(chunk);
        }
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(body===null||typeof body!=='object'||Object.keys(body).sort().join(',')!=='seq,status'){
          res.writeHead(400).end();return;
        }
        const result=store.push(scope,now,body.seq,body.status);
        if(result==='accepted')for(const client of clients.keys())deliver(client);
        res.writeHead(result==='accepted'||result==='duplicate'?200:responseCode(result)).end(result);
      }catch{
        if(!res.headersSent)res.writeHead(400);
        res.end();
      }
      return;
    }
    res.writeHead(404).end();
  });

  server.listen(0,'127.0.0.1');await once(server,'listening');
  host='127.0.0.1:'+(server.address() as {port:number}).port;
  return {origin:'http://'+host,authorization,leaseId:scope.leaseId,maxClients,ttl,maxBody,
    active:()=>clients.size,
    expire(){now=ttl;for(const client of clients.keys())deliver(client);},
    async close(){
      for(const client of clients.keys())client.end();
      clients.clear();
      const closed=new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
      server.closeAllConnections();await closed;
    },
  };
}

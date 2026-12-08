import type {ServerType} from '../../../../apps/server/test-dependencies.ts';
import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';
import {performance} from 'node:perf_hooks';
import {WebSocket,WebSocketServer} from 'ws';
import {MockDeviceError,type MockDevices} from '../../../../apps/server/test-dependencies.ts';
import {MockDeviceRequest,type Principal} from '../../../../apps/server/test-dependencies.ts';

const path='/v1/mock/devices/ws',maxFrame=16*1024,maxConnections=16,maxMessagesPerSecond=96;
const statusText={400:'Bad Request',401:'Unauthorized',403:'Forbidden',404:'Not Found',503:'Service Unavailable'} as const;

function refuse(socket:Duplex,status:keyof typeof statusText){
  socket.on('error',()=>socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${statusText[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachMockDeviceSocket(server:ServerType,devices:MockDevices,port:number,
  authenticate:(authorization:string|undefined)=>(Principal&{nodeId?:string})|undefined){
  const options={noServer:true,maxPayload:maxFrame,perMessageDeflate:false,autoPong:false,
    maxFragments:64,maxBufferedChunks:256,allowSynchronousEvents:false};
  const ws=new WebSocketServer(options);
  const peers=new Map<WebSocket,boolean>();
  let stopping=false;
  const allowedHosts=new Set(['127.0.0.1:'+port,'localhost:'+port]);
  if(port===80){allowedHosts.add('127.0.0.1');allowedHosts.add('localhost');}
  server.on('upgrade',(req:IncomingMessage,socket:Duplex,head:Buffer)=>{
    const h=req.headers;
    if(req.url!==path)return refuse(socket,404);
    if(stopping)return refuse(socket,503);
    // This native Mock ingress is not a browser endpoint or a proxy tunnel.
    if(req.socket.remoteAddress!=='127.0.0.1'||!allowedHosts.has(h.host??'')||
      Object.keys(h).some(name=>name==='origin'||name==='forwarded'||name.startsWith('x-forwarded-')))
      return refuse(socket,403);
    if(h['sec-websocket-protocol']!==undefined)return refuse(socket,400);
    const principal=req.headersDistinct.authorization?.length===1?authenticate(h.authorization):undefined;
    if(!principal)return refuse(socket,401);
    if(peers.size>=maxConnections)return refuse(socket,503);
    ws.handleUpgrade(req,socket,head,connection=>{
      peers.set(connection,true);
      connection.on('pong',()=>peers.set(connection,true));
      connection.once('close',()=>peers.delete(connection));
      connection.on('error',()=>{}); // ws handles protocol closes; do not cut off its close frame.
      let binding:{nodeId:string;leaseId:string}|undefined;
      let period=performance.now(),frames=0;
      const reply=(result:unknown)=>{
        if(connection.readyState!==WebSocket.OPEN)return;
        connection.send(JSON.stringify(result),err=>{if(err)connection.terminate();});
      };
      const admit=()=>{
        if(stopping||connection.readyState!==WebSocket.OPEN)return false;
        if(principal.nodeId!==undefined){
          const current=authenticate(h.authorization);
          if(!current||current.nodeId!==principal.nodeId||current.actor!==principal.actor||current.tenant!==principal.tenant){
            connection.close(1008,'device grant expired');return false;
          }
        }
        const now=performance.now();
        if(now-period>=1000){period=now;frames=0;}
        if(++frames<=maxMessagesPerSecond&&connection.bufferedAmount<=maxFrame*2)return true;
        connection.close(1008,'request limit');
        return false;
      };
      connection.on('ping',data=>{if(admit())connection.pong(data,false,error=>{if(error)connection.terminate();});});
      connection.on('message',(raw,isBinary)=>{
        if(!admit())return;
        if(isBinary){connection.close(1003,'text only');return;}
        let json:unknown;
        try{json=JSON.parse(raw.toString());}
        catch{reply({v:1,error:'invalid_message'});return;}
        const parsed=MockDeviceRequest.safeParse(json);
        if(!parsed.success){reply({v:1,error:'invalid_message'});return;}
        const input=parsed.data;
        if(principal.nodeId!==undefined&&input.nodeId!==principal.nodeId){
          connection.close(1008,'device grant scope');return;
        }
        // Pin a socket only after the durable lease check succeeds. Only reconnecting
        // with that lease can resume; the socket closing never revokes it early.
        if(binding&&(input.nodeId!==binding.nodeId||input.op==='register'||input.leaseId!==binding.leaseId)){
          connection.close(1008,'lease scope');return;
        }
        if(!binding&&input.op!=='register'&&input.op!=='resume'&&input.op!=='snapshot'){
          reply({v:1,error:'bind_required'});return;
        }
        try{
          const result=devices.request(principal,input);
          if(!binding){
            const leaseId=input.op==='register'?result.leaseId:input.leaseId;
            if(!leaseId)throw new Error('missing lease');
            binding={nodeId:input.nodeId,leaseId};
          }
          reply(result);
        }catch(error){
          reply({v:1,error:error instanceof MockDeviceError?error.code:'unavailable'});
        }
      });
    });
  });
  const keepalive=setInterval(()=>{
    for(const [socket,alive] of peers){
      if(!alive||socket.readyState!==WebSocket.OPEN){socket.terminate();continue;}
      peers.set(socket,false);
      socket.ping(undefined,undefined,error=>{if(error)socket.terminate();});
    }
  },30_000).unref();
  return ()=>{
    stopping=true;
    clearInterval(keepalive);
    for(const socket of peers.keys())socket.terminate();
    ws.close();
  };
}

import {once} from 'node:events';
import {createServer,type Server} from 'node:https';
import {mockDeviceTlsPort,readMockTlsPem} from '../../../../apps/server/test-dependencies.ts';

export async function mockDeviceTlsServer(env:NodeJS.ProcessEnv,httpPort:number,sqlite:boolean){
  const port=env.RUNDO_MOCK_DEVICE_TLS_PORT;
  const cert=env.RUNDO_MOCK_DEVICE_TLS_CERT_FILE,key=env.RUNDO_MOCK_DEVICE_TLS_KEY_FILE;
  if(port===undefined&&cert===undefined&&key===undefined)return;
  if(!sqlite||env.RUNDO_MOCK_DEVICE_WS!=='1'||!cert||!key)
    throw Error('Mock WSS 要求 SQLite、RUNDO_MOCK_DEVICE_WS=1、独立端口及证书和私钥。');
  const wssPort=mockDeviceTlsPort(port,httpPort);
  const [certBytes,keyBytes]=await Promise.all([readMockTlsPem(cert),readMockTlsPem(key,true)]);
  let server:Server;
  try{
    server=createServer({cert:certBytes,key:keyBytes,minVersion:'TLSv1.2',handshakeTimeout:5000,
      headersTimeout:5000,requestTimeout:5000,keepAliveTimeout:1000},(_request,response)=>{
      response.writeHead(404,{'Connection':'close','Content-Length':'0'});
      response.end();
    });
  }catch{throw Error('Mock TLS 证书或私钥无效或不匹配。');}
  server.maxConnections=32;
  return {server,port:wssPort};
}

export async function listenMockDeviceTls({server,port}:{server:Server;port:number}){
  const listening=once(server,'listening');
  server.listen(port,'127.0.0.1');
  try{await listening;}
  catch{throw Error('无法绑定独立的 Mock WSS 回环端口；不会降级到明文 WebSocket。');}
}

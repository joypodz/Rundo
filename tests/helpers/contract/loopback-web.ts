import {createServer} from 'node:http';
import {isLocalPreviewRequest} from '../../../apps/server/src/security/loopback.ts';

export async function listenFixtureWeb(app:{fetch(request:Request):Response|Promise<Response>},strict=false){
  let origin='';
  const server=createServer(async(req,res)=>{
    try{
      const data:Buffer[]=[];let bytes=0;
      if(!req.url||!req.url.startsWith('/')||req.url.startsWith('//')){res.writeHead(400);res.end();return;}
      for await(const chunk of req){
        const value=Buffer.from(chunk);bytes+=value.length;
        if(bytes>65536){res.writeHead(413);res.end();return;}
        data.push(value);
      }
      const headers=new Headers();
      for(const [name,value] of Object.entries(req.headers))if(typeof value==='string')headers.set(name,value);
      const request=new Request(origin+req.url,{method:req.method,headers,body:data.length?Buffer.concat(data):undefined});
      if(strict&&!isLocalPreviewRequest(request,Number(new URL(origin).port))){res.writeHead(403);res.end();return;}
      const response=await app.fetch(request);
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
    }catch{res.writeHead(500);res.end();}
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Fixture did not bind to loopback');
  origin='http://127.0.0.1:'+address.port;
  return {
    origin,
    request:(path:string,body?:unknown,authorization='Fixture')=>fetch(origin+path,{
      method:body===undefined?'GET':'POST',headers:{authorization,'content-type':'application/json'},redirect:'error',
      body:body===undefined?undefined:JSON.stringify(body),
    }),
    async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));},
  };
}

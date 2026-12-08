import {createServer} from 'node:http';

export async function listenFixtureWeb(app:{fetch(request:Request):Response|Promise<Response>}){
  const server=createServer(async(req,res)=>{
    try{
      const data:Buffer[]=[];
      for await(const chunk of req)data.push(Buffer.from(chunk));
      const headers=new Headers();
      for(const [name,value] of Object.entries(req.headers))if(typeof value==='string')headers.set(name,value);
      const response=await app.fetch(new Request('http://127.0.0.1'+req.url,{
        method:req.method,headers,body:data.length?Buffer.concat(data):undefined,
      }));
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
    }catch{res.writeHead(500);res.end();}
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Fixture did not bind to loopback');
  return {
    request:(path:string,body?:unknown,authorization='Fixture')=>fetch('http://127.0.0.1:'+address.port+path,{
      method:body===undefined?'GET':'POST',headers:{authorization,'content-type':'application/json'},redirect:'error',
      body:body===undefined?undefined:JSON.stringify(body),
    }),
    async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));},
  };
}

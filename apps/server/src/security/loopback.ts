/** Reject browser/DNS aliases and proxy routing before the local-only app sees a request. */
export function isLocalPreviewRequest(request:Request,port:number){
  if(request.headers.has('forwarded')||request.headers.has('x-forwarded-host'))return false;
  const url=new URL(request.url);
  if(url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname)||Number(url.port||80)!==port)
    return false;
  const host=request.headers.get('host');
  if(host){
    const valid=['127.0.0.1:'+port,'localhost:'+port];
    if(port===80)valid.push('127.0.0.1','localhost');
    if(!valid.includes(host.toLowerCase()))return false;
  }
  const origin=request.headers.get('origin');
  return !origin||origin===url.origin;
}

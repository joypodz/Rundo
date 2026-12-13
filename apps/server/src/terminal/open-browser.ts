import {spawn} from 'node:child_process';

export function canAutoOpen(env=process.env){
  return !(env.CI||env.SSH_TTY||env.SSH_CLIENT||env.SSH_CONNECTION);
}

/** Only open links created by the bound loopback listener. Never interpolate into a shell. */
export function openBrowser(url:string,failed:()=>void){
  const address=new URL(url);
  if(address.protocol!=='http:'||address.hostname!=='127.0.0.1'||!address.port||address.username||address.password)
    throw Error('只允许打开本机 Rundo 链接。');
  const child=spawn(process.platform==='darwin'?'/usr/bin/open':'/usr/bin/xdg-open',[url],
    {shell:false,stdio:'ignore'});
  child.once('error',failed);
  child.once('exit',code=>{if(code!==0)failed();});
  child.unref();
}

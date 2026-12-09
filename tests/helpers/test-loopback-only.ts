import {Socket} from 'node:net';

// Enforce the default suite's no-provider contract below MSW, so intercepted
// requests still work but a missing stub cannot open a socket to a real service.
const installed=Symbol.for('rundo.tests.loopback-only');
const prototype=Socket.prototype as typeof Socket.prototype & {[installed]?:true};
if(!prototype[installed]){
  const connect=prototype.connect;
  prototype.connect=function(this:Socket,...args:Parameters<Socket['connect']>){
    const raw:unknown[]=Array.isArray(args[0])?args[0]:args;
    const [first,second]=raw;
    const options=typeof first==='object'&&first!==null?first as {path?:unknown;host?:unknown}:undefined;
    const host=options?.host??(typeof first==='number'&&typeof second==='string'?second:undefined);
    if(!options?.path&&host!==undefined&&host!=='127.0.0.1'&&host!=='::1'&&host!=='localhost')
      throw new Error('Test network blocked a non-loopback socket; provide a test interceptor.');
    return Reflect.apply(connect,this,args);
  } as Socket['connect'];
  Object.defineProperty(prototype,installed,{value:true});
}

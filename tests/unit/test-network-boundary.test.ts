import {Socket} from 'node:net';
import {expect,it} from 'vitest';

it('blocks native TCP connections to non-loopback addresses before they can start',()=>{
  const socket=new Socket();
  try{
    // RFC 5737 documentation-only address. This assertion must throw before I/O.
    expect(()=>socket.connect({host:'192.0.2.1',port:443})).toThrow('Test network blocked');
  }finally{socket.destroy();}
});

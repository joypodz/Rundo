import {generateKeyPairSync,sign} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {desktopTrustGate} from '../../apps/server/src/terminal/desktop-trust.ts';

const a='a'.repeat(64),b='b'.repeat(64);
function fixture(scope=a){
  let saved:string|undefined,time=0,active=true;
  const issue=vi.fn(async()=> '123456781234'),notice=vi.fn(),disconnect=vi.fn();
  const store={async read(){return saved;},async add(key:string){saved=key;},async remove(){saved=undefined;}};
  const mount=(scope:string)=>desktopTrustGate({scope,current:()=>active,issue,notice,disconnect},store,()=>time);
  const pair=()=>generateKeyPairSync('ed25519');
  const keys=pair();
  const proof=(hello:{scope:string;nonce:string},key=keys)=>({
    key:key.publicKey.export({type:'spki',format:'der'}).toString('base64'),
    signature:sign(null,Buffer.from('rundo-desktop-v1:'+hello.scope+':'+hello.nonce),key.privateKey).toString('base64'),
  });
  const attach=(gate:ReturnType<typeof mount>,key=keys)=>{
    const hello=gate.challenge();return gate.authenticate(hello.nonce,proof(hello,key));
  };
  return {gate:mount(scope),mount,issue,notice,disconnect,proof,pair,attach,advance(){time+=61_000;},inactive(){active=false;}};
}
describe('local desktop trust',()=>{
  it('prompts for the installation key once, reconnects on a new challenge, and revokes live access',async()=>{
    const f=fixture(),g=f.gate;
    expect(await g.confirm()).toBe(false);
    const pending=await f.attach(g);
    expect(pending).toMatchObject({state:'pending',fingerprint:expect.stringMatching(/^[0-9a-f]{12}$/)});
    expect(await f.attach(g)).toEqual(pending);
    expect(f.notice).toHaveBeenCalledTimes(1);
    expect(f.issue).not.toHaveBeenCalled();
    expect(await g.confirm()).toBe(true);
    expect(await f.attach(g)).toEqual({state:'ready',code:'123456781234'});
    g.close();
    const resumed=f.mount(a);
    expect(await f.attach(resumed)).toEqual({state:'ready',code:'123456781234'});
    expect(await f.attach(resumed,f.pair())).toEqual({state:'blocked'});
    expect(await resumed.revoke()).toBe(true);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(await f.attach(resumed)).toMatchObject({state:'pending'});
  });
  it('rejects wrong challenges and scope, expires unconfirmed requests, and ignores requests for unavailable runtimes',async()=>{
    const f=fixture(),g=f.gate;
    const first=g.challenge(),second=g.challenge();
    expect(await g.authenticate(second.nonce,f.proof(first))).toEqual({state:'offline'});
    expect(await g.authenticate(first.nonce,f.proof({...first,scope:b}))).toEqual({state:'offline'});
    expect(await f.attach(g)).toMatchObject({state:'pending'});
    expect(await f.attach(g,f.pair())).toEqual({state:'blocked'});
    f.advance();
    expect(await g.confirm()).toBe(false);
    expect(f.issue).not.toHaveBeenCalled();
    f.inactive();
    expect(await f.attach(g)).toEqual({state:'offline'});
  });
});

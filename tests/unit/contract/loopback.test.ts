import assert from 'node:assert/strict';
import test from 'node:test';
import {isLocalPreviewRequest} from '../../../apps/server/src/security/loopback.ts';

test('local preview rejects DNS aliases, forwarded requests and cross-origin browser requests',()=>{
  const port=8787;
  const local='http://127.0.0.1:8787/__test/console';
  const accept=(url:string,headers:Record<string,string>={})=>isLocalPreviewRequest(new Request(url,{headers}),port);
  assert.equal(accept(local),true);
  assert.equal(accept(local,{host:'127.0.0.1:8787',origin:'http://127.0.0.1:8787'}),true);
  assert.equal(accept('http://localhost:8787/health',{host:'localhost:8787'}),true);
  assert.equal(accept('http://outside.invalid:8787/__test/console'),false);
  assert.equal(accept(local,{host:'outside.invalid:8787'}),false);
  assert.equal(accept(local,{origin:'http://outside.invalid'}),false);
  assert.equal(accept(local,{origin:'null'}),false);
  assert.equal(accept(local,{'x-forwarded-host':'localhost:8787'}),false);
  assert.equal(accept(local,{forwarded:'host=localhost:8787'}),false);
  assert.equal(accept('https://127.0.0.1:8787/'),false);
  assert.equal(accept('http://localhost:80/'),false);
});

import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {HttpMockDriver} from '../helpers/agent-drivers/http-mock.ts';

const server=setupServer();
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));
afterEach(()=>server.resetHandlers());
afterAll(()=>server.close());

it('verifies start, resume, and cancel at the HTTP/SSE boundary',async()=>{
  const origin='http://127.0.0.1:19091',token='a'.repeat(64),driver=new HttpMockDriver(19091,token);
  const admitted=vi.fn(),readCursor=vi.fn(),cancelled=vi.fn();
  server.use(
    http.post(origin+'/runs',async ({request})=>{
      admitted(request.headers.get('authorization'),await request.json());
      return HttpResponse.json({externalId:'fixture-remote'},{status:201});
    }),
    http.get(origin+'/runs/fixture-remote/events',({request})=>{
      readCursor(request.headers.get('last-event-id'));
      return new HttpResponse('id: 2\nevent: status\ndata: {"externalId":"fixture-remote","seq":2,"state":"running"}\n\n',
        {headers:{'content-type':'text/event-stream'}});
    }),
    http.post(origin+'/runs/fixture-remote/cancel',async ({request})=>{
      cancelled(await request.json());
      return new HttpResponse(null,{status:202});
    }),
  );
  const start={runId:'fixture',idempotencyKey:'fixture:start',prompt:'synthetic prompt'};
  expect(await driver.start(start)).toEqual({externalId:'fixture-remote'});
  expect(admitted).toHaveBeenCalledExactlyOnceWith('Bearer '+token,start);
  const iterator=driver.observe('fixture-remote',1);
  expect((await iterator.next()).value).toMatchObject({seq:2,state:'running'});
  await iterator.return(undefined);
  expect(readCursor).toHaveBeenCalledExactlyOnceWith('1');
  await driver.requestCancel('fixture-remote','fixture:stop');
  expect(cancelled).toHaveBeenCalledExactlyOnceWith({idempotencyKey:'fixture:stop'});
});

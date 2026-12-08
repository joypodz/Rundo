import {setTimeout as wait} from 'node:timers/promises';
import {SqliteTunnelStore} from '@rundo/db/tunnel-store';
import {makeTunnelRoutes} from './tunnel-routes.ts';

/** Caller supplies an isolated database and pairs the device in a separate trusted operation. */
export function makeSqliteTunnelRoutes(store:SqliteTunnelStore){
  return makeTunnelRoutes({
    async authenticate(header){return store.authenticate(header);},
    async subscribe(lease,after,signal){
      const initial=store.after(lease,after);
      if(!initial)return undefined;
      return (async function*(){
        let cursor=after,batch=initial;
        while(!signal.aborted&&lease.valid()){
          for(const item of batch){
            if(signal.aborted||!lease.valid())return;
            cursor=item.seq;yield item;
          }
          try{await wait(100,undefined,{signal});}catch{return;}
          const next=store.after(lease,cursor);
          if(!next)return;
          batch=next;
        }
      })();
    },
    async post(lease,events){return store.accept(lease,events);},
  });
}

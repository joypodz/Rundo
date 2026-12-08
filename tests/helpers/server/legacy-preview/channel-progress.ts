import type {Principal,PreviewReceiptScope} from '../../../../apps/server/test-dependencies.ts';
import type {Task} from '../../../../apps/server/test-dependencies.ts';
import {makeTaskEvents,type EventClock} from '../../../../apps/server/src/task-events.ts';

type Maybe<T>=T|Promise<T>;
export type ChannelProgressStore={
  get(who:Principal,id:string):Maybe<Task|undefined>;
  taskState(who:Principal,id:string):Maybe<string|undefined>;
  ownsTask(who:Principal,id:string):Maybe<boolean>;
  trace(who:Principal,id:string,after:number):Maybe<Array<{seq:number;kind:string;state:string}>>;
};

/** Only project status events from the original Mock channel/thread. Never formats or sends a provider message. */
export function scopedChannelProgress(store:ChannelProgressStore,clock?:EventClock){
  const events=makeTaskEvents(store,undefined,clock);
  return (who:Principal,source:PreviewReceiptScope,thread:string,id:string,after:number,signal:AbortSignal)=>
    events(who,id,after,signal,'batch',async()=>{
      const task=await store.get(who,id);
      return Boolean(task&&task.channel===source.channel&&task.installation===source.installation&&task.thread===thread);
    });
}

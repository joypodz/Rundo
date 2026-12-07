import type { Channel, Incoming, Route } from './contracts.ts';
import type { Store } from './store.ts';

export const localRoute: Route = { channel:'local',account:'local',conversation:'cli',thread:'main',sender:'owner' };
export const routeKey = (r: Route) => JSON.stringify([r.channel,r.account,r.conversation,r.thread,r.sender]);
export const localChannel: Channel = {
  normalize(value): Incoming {
    const v = value as { messageId?: unknown; text?: unknown };
    if (!v || typeof v.messageId !== 'string' || !v.messageId || v.messageId.length > 256 ||
        typeof v.text !== 'string' || !v.text.trim() || v.text.length > 16000) throw new Error('事件 ID 或任务正文无效');
    return { route:localRoute,messageId:v.messageId,text:v.text.trim() };
  },
  async deliver(_route,message) { console.log(JSON.stringify(message)); }
};
// Local delivery is replayable by design; stable ids let readers deduplicate.
export async function inbox(store: Store) {
  for (const row of store.db.prepare('SELECT id,text FROM outbox WHERE route=? ORDER BY created_at,rowid').all(routeKey(localRoute))) {
    await localChannel.deliver(localRoute,{id:String(row.id),text:String(row.text)});
  }
}

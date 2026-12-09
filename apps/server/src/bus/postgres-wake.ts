import type {PgConnection} from '../storage/postgres-pool.ts';

type Connect=Readonly<{connect():Promise<PgConnection>}>;
const reconnectMs=2_000;

/** A notification only shortens the next authenticated worker poll. */
export function startPostgresWake(pool:Connect,schema:string,wake:()=>void){
  if(!/^rundo_[a-z0-9_]{1,39}$/.test(schema))throw Error('PostgreSQL 监听范围无效');
  const channel='rundo_runtime_'+schema;
  let closed=false,active:PgConnection|undefined,opening:Promise<void>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  function retry(){
    if(closed||timer)return;
    timer=setTimeout(()=>{timer=undefined;start();},reconnectMs);
    timer.unref();
  }
  function retire(connection:PgConnection){
    if(active!==connection)return;
    active=undefined;
    // Never return a listening connection to the query pool.
    connection.release(true);retry();
  }
  function start(){
    if(closed||opening||active)return;
    let connection:PgConnection|undefined;
    opening=(async()=>{
      try{
        connection=await pool.connect();
        if(closed){connection.release(true);return;}
        const current=connection;active=current;
        current.on('error',()=>retire(current));
        current.on('notification',message=>{
          if(!closed&&active===current&&message.channel===channel&&!message.payload){
            try{wake();}catch{/* A notifier is not a worker or its error reporter. */}
          }
        });
        await current.query('LISTEN "'+channel+'"',[]);
      }catch{
        if(connection&&active===connection)retire(connection);
        else retry();
      }
    })().finally(()=>{opening=undefined;});
  }
  start();
  return async()=>{
    if(!closed){
      closed=true;clearTimeout(timer);
      if(active)retire(active);
    }
    await opening;
  };
}

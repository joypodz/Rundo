// Isolated real PostgreSQL, never an existing URL, service or data directory.
// Only the invoking Unix user can reach its socket or its data.
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {mkdtemp,stat,realpath,rm} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import assert from 'node:assert/strict'

export async function privatePostgres(binPath,exercise){
  if(!binPath||!isAbsolute(binPath)||!process.getuid?.())throw Error('Run as a regular user with an absolute trusted PostgreSQL bin directory')
  const bin=await realpath(binPath)
  const base=await realpath(await mkdtemp('/tmp/rundo-probe-'))
  const port=54628,data=join(base,'db'),log=join(base,'postgres.log')
  const env={LANG:'C',LC_ALL:'C',HOME:base,PATH:bin+':/usr/bin:/bin'}
  const command=(exe,args)=>execFileSync(join(bin,exe),args,{cwd:base,env,timeout:60000,stdio:['ignore','pipe','pipe']})
  const clients=new Set()
  let started=false
  try{
    assert.equal((await stat(base)).mode&0o077,0)
    // A separate proof process has no need to consult PGHOST, PGSERVICE or a real passfile.
    for(const key of Object.keys(process.env))if(key.startsWith('PG'))delete process.env[key]
    process.env.HOME=base
    const {Client,Pool}=createRequire(new URL('../../../apps/server/package.json',import.meta.url))('pg')
    const connection={host:data,port,user:'rundo_test',database:'postgres',ssl:false,password:'synthetic',
      connectionTimeoutMillis:4000,statement_timeout:12000,application_name:'rundo-private-proof'}
    const pool=()=>new Pool({...connection,max:10})
    const connect=async()=>{
      const client=new Client(connection)
      clients.add(client)
      await client.connect()
      return client
    }
    command('initdb',['-D',data,'-U','rundo_test','-E','UTF8','--locale=C','--auth-host=reject','--auth-local=trust'])
    const start=()=>{
      command('pg_ctl',['-D',data,'-w','-l',log,'-o',
        "-c listen_addresses='' -c unix_socket_directories=. -c unix_socket_permissions=0700 -p "+port+" -c shared_buffers=32MB -c max_connections=24",'start'])
      started=true
    }
    const restart=async()=>{
      await Promise.all(Array.from(clients,client=>client.end()))
      clients.clear()
      command('pg_ctl',['-D',data,'-w','-m','fast','stop'])
      started=false
      start()
    }
    start()
    const root=await connect()
    const {rows:[info]}=await root.query("SELECT current_setting('server_version') AS version, current_setting('listen_addresses') AS listen, current_setting('fsync') AS fsync,current_setting('synchronous_commit') AS sync,inet_server_addr() IS NULL AS private_socket")
    assert.ok(info.private_socket&&info.listen===''&&info.fsync==='on'&&info.sync==='on')
    return await exercise({connect,restart,root,info,pool})
  }finally{
    await Promise.allSettled(Array.from(clients,client=>client.end()))
    if(started)command('pg_ctl',['-m','fast','-D',data,'-w','stop'])
    await rm(base,{recursive:true,force:true})
  }
}

export function transactionPort(connection,afterBody){
  const query=(sql,values=[])=>connection.query(sql,values)
  return {query,async transaction(fn){
    await query('BEGIN')
    try{
      const result=await fn({query})
      await afterBody?.(result)
      await query('COMMIT')
      return result
    }catch(error){
      await query('ROLLBACK')
      throw error
    }
  }}
}

import {createRequire} from 'node:module';
import type {Queryable} from '@rundo/db/postgres-outbox';
import type {StorageConfig} from './storage.ts';

export type PgConnection=Queryable&{release(destroy?:boolean):void;on(event:'error',callback:()=>void):void;
  on(event:'notification',callback:(notice:Readonly<{channel:string;payload?:string}>)=>void):void;
};
type Pool=Queryable&{connect():Promise<PgConnection>;end():Promise<void>;on(event:'error',callback:()=>void):void};
const require=createRequire(import.meta.url);

export function openPostgresPool(config:Extract<StorageConfig,{kind:'postgres'}>){
  if(!/^rundo_[a-z0-9_]{1,39}$/.test(config.schema))throw Error('PostgreSQL schema 不安全');
  const {Pool}=require('pg') as {Pool:new(settings:Record<string,unknown>)=>Pool};
  return new Pool({connectionString:config.url,options:'-c search_path='+config.schema,
    max:6,connectionTimeoutMillis:3000,statement_timeout:5000});
}

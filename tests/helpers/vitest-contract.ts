import {test} from 'vitest';

type Cleanup=()=>unknown|Promise<unknown>;
type Options=Readonly<{skip?:boolean|string;timeout?:number}>;
type Context=Readonly<{after(cleanup:Cleanup):void;skip(reason?:string):void}>;
type Body=(context:Context)=>unknown|Promise<unknown>;

// The historical HTTP/controller contracts stay where their relative fixtures expect them.
// Register them with Vitest instead of starting a second Node test runner.
export default function registerContract(name:string,options:Options|Body,body?:Body){
  const execute=typeof options==='function'?options:body;
  if(typeof execute!=='function')throw Error('缺少契约用例回调');
  const flags=typeof options==='function'?{}:options;
  if(Object.keys(flags).some(key=>key!=='skip'&&key!=='timeout'))throw Error('不支持的历史测试选项');
  test(name,{skip:Boolean(flags.skip),...(flags.timeout===undefined?{}:{timeout:flags.timeout})},async context=>{
    await execute({
      after(cleanup){context.onTestFinished(async()=>{await cleanup();});},
      skip(reason){context.skip(reason);},
    });
  });
}

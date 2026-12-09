import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {expect,test} from 'vitest';

test('editor command opens only its user-confirmed local production chat port',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../../apps/vscode-extension/package.json',import.meta.url),'utf8'));
  expect(manifest.contributes.commands.map((command:{command:string})=>command.command)).toEqual(['rundo.openChat','rundo.localTaskStatus']);
  const entry=await readFile(new URL('../../apps/vscode-extension/extension.cjs',import.meta.url),'utf8');
  let run:(()=>Promise<void>)|undefined;
  let port:string|undefined;
  const opened:string[]=[];
  const vscode={
    commands:{registerCommand:(command:string,action:()=>Promise<void>)=>{
      if(command==='rundo.openChat')run=action;return {dispose(){}};
    }},
    window:{showInputBox:async(options:{value?:string;validateInput:(value:string)=>string|undefined})=>{
      expect(options.value).toBe('4444');
      expect(options.validateInput('1')).toBeUndefined();
      expect(options.validateInput('65536')).toBeDefined();
      expect(options.validateInput('80@other-host')).toBeDefined();
      return port;
    }},
    env:{openExternal:async(url:string)=>{opened.push(url);return true;}},
    Uri:{parse:(value:string)=>value},
  };
  const exported:{activate?:(context:{subscriptions:unknown[]})=>void}={};
  vm.runInNewContext(entry,{
    exports:exported,process:{env:{RUNDO_PORT:'4444'}},
    require:(name:string)=>{expect(name).toBe('vscode');return vscode;},
  });
  const subscriptions:unknown[]=[];
  exported.activate!({subscriptions});
  expect(subscriptions).toHaveLength(2);
  await run!(); // Cancelled
  port='80@other-host';
  await run!(); // Values are checked again before the browser receives them.
  expect(opened).toEqual([]);
  port='65535';
  await run!();
  expect(opened).toEqual(['http://127.0.0.1:65535/chat']);
});

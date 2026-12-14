import {pairRuntimeView} from './desktop.ts';
import {listenDesktopTrust} from './desktop-trust.ts';

export async function desktopController(runtime:Omit<Parameters<typeof pairRuntimeView>[0],'closed'>,scope:string,notice:(text:string)=>void){
  let pair:Awaited<ReturnType<typeof pairRuntimeView>>|undefined,opening=false,closed=false,epoch=0;
  function disconnect(){epoch++;pair?.close();}
  async function issue(){
    if(pair||opening||closed||!runtime.current())return;
    opening=true;
    const at=epoch;
    try{
      const next=await pairRuntimeView({...runtime,closed(){
        pair=undefined;
        if(!closed)notice('Rundo 桌面连接已关闭。');
      }});
      if(closed||at!==epoch||!runtime.current()){next.close();return;}
      pair=next;
      return pair.code;
    }finally{opening=false;}
  }
  // Startup without a usable discovery socket still supports the manual path.
  const trust=await listenDesktopTrust({scope,current:()=>!closed&&runtime.current(),issue,disconnect,notice}).catch(()=>undefined);
  return {
    async manual(){
      if(pair||opening){disconnect();return;}
      try{
        const code=await issue();
        if(code)notice('Rundo 桌面配对码 '+code.match(/.{4}/g)!.join(' ')+'（两分钟有效，请勿分享）。手动连接不会保存信任。');
      }catch{notice('无法配对。请检查本机私有目录或按 d 重试。');}
    },
    async confirm(){
      try{notice(await trust?.confirm()?'已信任此插件。它会自动重连当前工作区。':'没有可确认的请求，或当前工作区已有信任。');}
      catch{notice('未能保存本机信任，仍可按 d 使用一次性配对。');}
    },
    async revoke(){
      try{notice(await trust?.revoke()?'已撤销当前工作区的插件信任。':'没有撤销信任，请稍后重试。');}
      catch{notice('连接已断开，但未能删除信任，请检查本机目录。');}
    },
    close(){closed=true;trust?.close();disconnect();},
  };
}

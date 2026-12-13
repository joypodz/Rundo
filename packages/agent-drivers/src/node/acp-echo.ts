import type {ClientContext} from '@agentclientprotocol/sdk/experimental/v2/unstable';

type Session=Awaited<ReturnType<ReturnType<ClientContext['buildSession']>['start']>>;
type Update=Awaited<ReturnType<Session['nextUpdate']>>['update'];
const invalid=()=>Error('ACP 提示归属无法确认');
// The pinned bridge reports a foreground transition once. Session metadata
// may arrive before insertion, including network/config notices on cold starts.
// Discard those frames entirely. Anything carrying work still breaks the link.
const metadata=new Set(['session_info_update','config_option_update','available_commands_update','notice','usage_update']);

/** Do not forward any output before observing this exact prompt receipt.
 * The Codex bridge can emit running before the echo and represents a single text
 * prompt as one user_message_chunk. Retain only the preceding running evidence
 * for that wire format. Idle, unknown or intervening output cannot cross turns. */
export function matchAcpEcho(messageId:string,prompt:string|ReadonlyArray<{type:'text';text:string}>,codex:boolean){
  const expected=typeof prompt==='string'?[prompt]:prompt.map(block=>block.text);
  let echoed=false,early:Update|undefined,index=0;
  return (update:Update,running:boolean):Update|undefined=>{
    if(update.sessionUpdate==='user_message'){
      if(update.messageId!==messageId||running||index>0)throw invalid();
      echoed=true;return;
    }
    if(codex&&update.sessionUpdate==='user_message_chunk'){
      const content=update.content;
      if(echoed||running||update.messageId!==messageId||!content||typeof content!=='object'||
        !('type' in content)||content.type!=='text'||!('text' in content)||content.text!==expected[index])throw invalid();
      if(++index<expected.length)return;
      echoed=true;
      return early;
    }
    if(echoed)return update;
    if(codex){
      if(update.sessionUpdate==='state_update')early=update.state==='running'?update:undefined;
      else if(!metadata.has(update.sessionUpdate))early=undefined;
    }
    return;
  };
}

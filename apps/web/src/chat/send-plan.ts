import type {Lookup} from './guide.ts';

type SendState=Readonly<{
  connected:boolean;
  sending:boolean;
  draft?:string;
  bareQuote?:string;
  modelMode:boolean;
  hasModel:boolean;
  pending:boolean;
  checking:boolean;
  receiptFault:boolean;
  lookup?:Lookup;
}>;

type SendPlan={kind:'blocked'|'retry'|'request'|'model'}|{kind:'local';lookup:Lookup};

/**
 * Both the button and the submit event use this side-effect-free decision.
 * Text is already trimmed. Matching a draft permits only the same receipt.
 * There is deliberately no execution or approval outcome. The server still
 * enforces the owner, workspace, request identity and exact approval.
 */
export function planChatSend(text:string,state:SendState):SendPlan{
  if(!state.connected||state.sending||!text||text===state.bareQuote)return {kind:'blocked'};
  if(state.draft!==undefined){
    return {kind:text===state.draft&&!state.modelMode&&!state.receiptFault&&!state.checking?'retry':'blocked'};
  }
  if(state.modelMode)return {kind:state.hasModel&&!state.pending&&!state.checking?'model':'blocked'};
  if(state.lookup)return {kind:'local',lookup:state.lookup};
  return {kind:state.pending||state.checking||state.receiptFault?'blocked':'request'};
}

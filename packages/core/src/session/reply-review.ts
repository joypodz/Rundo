/** A local owner's opinion of a visible reply. This is never a launch grant,
 * evidence of file changes, verification of an artifact, or a delivery receipt. */
export type ReplyOpinion='accepted'|'needs_changes'|'unreviewed';
export type ReplyView=Readonly<{
  target:string;through:number;revision:number;opinion:ReplyOpinion;
}>;
export type ReplyDecision=ReplyView&Readonly<{textDigest:string}>;
export function decideReplyReview(view:ReplyView,displayDigest:string,request:ReplyDecision){
  if(!/^[a-f0-9]{64}$/.test(displayDigest)||request.textDigest!==displayDigest||
    request.target!==view.target||request.through!==view.through||
    !['accepted','needs_changes','unreviewed'].includes(request.opinion))return;
  // A lost response may be replayed once, but a stale editor cannot undo a later choice.
  if(request.revision===view.revision-1&&view.opinion===request.opinion)return view;
  if(request.revision!==view.revision)return;
  if(request.opinion===view.opinion)return view;
  if(view.revision>=2_147_483_646)return;
  return {...view,opinion:request.opinion,revision:view.revision+1};
}

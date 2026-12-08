/** Mock-only result formatting. The caller still owns access and attachment delivery. */
export function mockResultCard(text:string){
  const bytes=Buffer.byteLength(text);
  if(!text||text.includes('\0')||!text.isWellFormed()||bytes>48_000)
    throw Error('模拟结果超出文本范围');
  if([...text].length<=4_000)return {kind:'inline' as const,text};
  const head=text.slice(0,400);
  const diff=head.startsWith('diff --git ')||/^--- [^\r\n]+\r?\n\+\+\+ /.test(head);
  return {kind:'attachment' as const,name:diff?'result.diff':'result.log',bytes};
}

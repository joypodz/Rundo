import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {planMockDiff} from '../tests/helpers/server/legacy-preview/mock-diff-plan.ts';
import {applyMockTextDiff} from '../tests/helpers/server/legacy-preview/mock-diff-apply.ts';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
test('Mock approved-format patch applies only to exact supplied text in memory, never follows filenames',()=>{
  for(const [before,after] of [['', 'hello'],['old','new\n'],['old\n',''],['旧\ntext','!新\ntext\n']] as const){
    const input={before,after,target:'fixture.ts',requestId:randomUUID(),baseDigest:digest(before)};
    const diff=planMockDiff(input)!.artifact.text;
    assert.deepEqual(applyMockTextDiff(diff,inputToApply(before)),{text:after,resultDigest:digest(after),
      scope:'memory-only',filesWritten:false,mockOnly:true});
    assert.equal(applyMockTextDiff(diff,inputToApply('stale base')),undefined);
    assert.equal(applyMockTextDiff(diff.replaceAll('fixture.ts','../fixture.ts'),inputToApply(before)),undefined);
    assert.equal(applyMockTextDiff(diff+'@@ -1,1 +1,1 @@\n',inputToApply(before)),undefined);
  }
});
function inputToApply(before:string){return {before,baseDigest:digest(before)};}

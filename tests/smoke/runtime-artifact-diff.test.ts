import {expect,it} from 'vitest';
import {parseArtifactDiff,previewArtifactDiff} from '../../apps/server/src/runtime/artifact-diff.ts';

const patch='--- a/src/config.ts\n+++ b/src/config.ts\n@@ -1 +1 @@\n-old\n+new\n@@ -3 +3 @@\n-before\n+after\n';
it('pins exact base, ordered hunks and resulting bytes only for the selected edits',()=>{
  const git='diff --git a/src/config.ts b/src/config.ts\nindex 1234abc..bbbaaac 100644\n'+patch;
  expect(parseArtifactDiff(git).path).toBe('src/config.ts');
  const {hunks}=parseArtifactDiff(patch),pair=hunks.map(hunk=>hunk.id),base='old\nkeep\nbefore\n';
  const one=previewArtifactDiff(patch,base,[hunks[1]!.id]);
  expect(one.text).toBe('old\nkeep\nafter\n');
  const both=previewArtifactDiff(patch,base,pair);
  expect(both.text).toBe('new\nkeep\nafter\n');
  expect(previewArtifactDiff(patch,base,[...pair].reverse())).toEqual(both);
  expect(one.decisionDigest).not.toBe(both.decisionDigest);
  expect(previewArtifactDiff(patch,base+'tail\n',pair).decisionDigest).not.toBe(both.decisionDigest);
  for(const invalid of [[],[pair[0]!,pair[0]!],['never-selected']])
    expect(()=>previewArtifactDiff(patch,base,invalid)).toThrow();
  expect(()=>previewArtifactDiff(patch,'changed\nkeep\nbefore\n',[pair[1]!])).toThrow();
});

it('keeps additions adjacent to their precise base line',()=>{
  const p='--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+top\n@@ -2,0 +4 @@\n+tail\n';
  const {hunks}=parseArtifactDiff(p);
  expect(previewArtifactDiff(p,'one\ntwo\n',hunks.map(h=>h.id)).text).toBe('top\none\ntwo\ntail\n');
});

it('rejects paths and diff forms that cannot be safely and deterministically reviewed',()=>{
  for(const path of ['../out','src/../../out','.git/config','/absolute','src/a\\x','src/aux.txt','src/file.','a//b']){
    expect(()=>parseArtifactDiff(patch.replaceAll('src/config.ts',path))).toThrow();
  }
  for(const input of [patch.replace('+++ b/src/config.ts','+++ b/src/other.ts'), 'diff --git a/x b/x\n'+patch,
    patch.replace('+new\n',''),patch.replace(' -3 +3 ',' -1 +1 '),patch.replace(' -3 +3 ',' -3 +4 '),
    patch+'\\ No newline at end of file\n',patch.replace('old','unsafe\u0000'),patch.repeat(3000)])
    expect(()=>parseArtifactDiff(input)).toThrow();
});

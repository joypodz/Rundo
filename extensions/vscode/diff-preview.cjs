'use strict';

const diffName=/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}\.diff$/;
const reference=/^artifact:\/\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const invalid=()=>Error('Invalid local diff metadata');
function decodeDiffOptions(value){
  if(!Array.isArray(value?.artifacts)||value.artifacts.length>8)throw invalid();
  return value.artifacts.filter(item=>typeof item?.name==='string'&&diffName.test(item.name)).map(item=>{
    if(typeof item.ref!=='string'||!reference.test(item.ref)||!Number.isInteger(item.bytes)||item.bytes<1||item.bytes>16_384)
      throw invalid();
    return {label:item.name,description:item.bytes+' bytes',ref:item.ref};
  });
}
function decodeDiff(value,ref){
  if(value?.v!==1||value.kind!=='artifact_preview'||typeof value.name!=='string'||!diffName.test(value.name)||
    typeof value.text!=='string'||[...value.text].length>4000||typeof value.truncated!=='boolean'||
    !Number.isInteger(value.originalBytes)||value.originalBytes<Buffer.byteLength(value.text)||value.originalBytes>16_384||
    (value.truncated?value.fullRef!==ref:Buffer.byteLength(value.text)!==value.originalBytes))throw invalid();
  return {name:value.name,text:value.text,truncated:value.truncated,originalBytes:value.originalBytes};
}
const escape=value=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function diffHtml(value){
  const note=value.truncated?'This preview is truncated. The original remains a private local artifact.':'Complete local diff preview.';
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'+
    '<title>Rundo Local Diff</title><body><h1>'+escape(value.name)+'</h1><p>'+note+'</p>'+
    '<p>Viewing does not apply or approve any change.</p><pre>'+escape(value.text)+'</pre></body></html>';
}
const artifactId=ref=>typeof ref==='string'?reference.exec(ref)?.[1]:undefined;
module.exports={artifactId,decodeDiff,decodeDiffOptions,diffHtml};

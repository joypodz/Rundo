'use strict';
const {constants}=require('node:fs');
const {lstat,open,realpath}=require('node:fs/promises');
const {basename,dirname,isAbsolute,normalize}=require('node:path');

const invalid=()=>Error('Unsafe local preview token');
module.exports.readLocalToken=async function readLocalToken(path){
  if(typeof path!=='string'||!isAbsolute(path)||normalize(path)!==path||basename(path)!=='local.token'||
    typeof process.getuid!=='function'||!constants.O_NOFOLLOW)throw invalid();
  const parent=dirname(path),owner=process.getuid();
  const privateMode=info=>info.uid===owner&&(info.mode&0o077)===0;
  if(await realpath(parent)!==parent)throw invalid();
  const directory=await lstat(parent);
  if(!directory.isDirectory()||!privateMode(directory))throw invalid();
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const data=Buffer.alloc(66);
  try{
    const info=await file.stat();
    if(!info.isFile()||!privateMode(info)||info.size!==65)throw invalid();
    let used=0;
    while(used<data.length){
      const {bytesRead}=await file.read(data,used,data.length-used);
      if(!bytesRead)break;
      used+=bytesRead;
    }
    const after=await lstat(parent);
    if(!after.isDirectory()||!privateMode(after)||after.dev!==directory.dev||after.ino!==directory.ino)throw invalid();
    const token=data.subarray(0,used).toString('ascii');
    if(used!==65||!/^[0-9a-f]{64}\n$/.test(token)||
      !data.subarray(0,65).equals(Buffer.from(token)))throw invalid();
    return token.slice(0,-1);
  }finally{data.fill(0);await file.close();}
};

import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {realpath,rm,mkdtemp} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
export const source=path=>import(pathToFileURL(join(process.cwd(),path)).href)
export const owner={tenant:'fixture',actor:'owner'},driver='local-acp'
export const clock=()=>performance.timeOrigin+performance.now()
export const round=n=>Math.round(n*1e3)/1e3
export function stats(time){
  if(!time.length)return {n:0}
  const s=time.slice().sort((a,b)=>a-b), q=k=>round(s[Math.max(0,Math.ceil(k*s.length)-1)])
  return {n:s.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1),mean:round(time.reduce((s,v)=>s+v,0)/s.length)}
}
export async function temp(f){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-isolated-lab-')))
  try{return await f(dir)}finally{await rm(dir,{force:true,recursive:true})}
}
export async function until(f,label,ms=5500){
  const t=performance.now()
  for(;;){
    const r=await f()
    if(r)return r
    assert.ok(performance.now()-t<ms,'timeout '+label)
    await delay(5)
  }
}

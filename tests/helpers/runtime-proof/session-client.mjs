// Only for synthetic ACP peers. Never accept a credential for another service.
import assert from 'node:assert/strict'

export async function discover(descriptors,phase='listed'){
  assert.equal(descriptors.length,1)
  const descriptor=descriptors[0]
  assert.ok(descriptor.type==='http'&&/^http:\/\/127\.0\.0\.1:\d+\/v1\/runtime\/session-mcp$/.test(descriptor.url))
  const authorization=descriptor.headers.find(h=>h.name==='Authorization')?.value
  assert.ok(/^Bearer rundo-session-[a-f0-9]{64}$/.test(authorization))
  let id=0
  const request=async(method,params={},notification=false)=>{
    const response=await fetch(descriptor.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),
      headers:{authorization,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id:++id}),method,params})})
    assert.ok(response.ok)
    return notification?undefined:response.json()
  }
  if(phase==='ignored')return
  const init=await request('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'fixture',version:'1'},capabilities:{}})
  assert.equal(init.result.protocolVersion,'2025-06-18')
  if(phase==='initialize')return
  await request('notifications/initialized',{},true)
  if(phase==='ready')return
  const listed=await request('tools/list')
  assert.ok(listed.result.tools.some(item=>item.name==='session_spawn'))
  return request
}

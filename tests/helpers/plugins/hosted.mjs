import {appendFile} from 'node:fs/promises';

const admitted=new Set();
export default {id:'hosted',apiVersion:1,setup(context){
  context.registerDriver('fixture',{
    capabilities:{protocolVersion:1,execution:'hosted',recoveryLookup:false,cancellation:false},
    async start(request,principal){
      if(principal?.tenant!=='fixture'||principal?.actor!=='operator'||request.idempotencyKey!==request.runId+':start')
        throw Error('invalid fixture admission');
      await appendFile(new URL('./starts',import.meta.url),request.runId+'\n',{mode:0o600});
      if(request.prompt==='uncertain synthetic fixture')throw Error('lost fixture receipt');
      admitted.add(request.runId);
      return {externalId:request.runId};
    },
    async getStatus(id){
      if(!admitted.has(id))throw Error('fixture never attached');
      return {state:'succeeded',summary:'<b>synthetic scoped receipt</b>'};
    },
  });
}};

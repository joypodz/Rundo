export default {id:'demo',apiVersion:1,setup(context){
  context.registerDriver('operator',{capabilities:{protocolVersion:1,execution:'local',recoveryLookup:false,cancellation:false},
    async start(){return {externalId:'fixture'};},async getStatus(){return {state:'running'};}});
  context.registerChannel('inbound',{async receive(){return undefined;}});
  context.registerSandboxProvider('isolated',{async create(){throw Error('fixture has no guest');},async resume(){throw Error('fixture has no guest');}});
  context.registerAuthProvider('session',{async authenticate(){return undefined;}});
}};

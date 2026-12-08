const boundedId=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
const sequence=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const allowedStates=['idle','busy'] as const;
export type TunnelScope=Readonly<{tenant:string;actor:string;nodeId:string;leaseId:string}>;
type Status=typeof allowedStates[number];
type Frame=Readonly<{seq:number;status:Status}>;
type PushResult='accepted'|'duplicate'|'scope'|'expired'|'invalid'|'conflict'|'gap'|'stale';
type ReadResult={kind:'ok';frames:Frame[];nextAfter:number}|{kind:'scope'|'expired'|'invalid'|'ahead'|'reset-required'};

/** V2.0 transport building block for synthetic metadata only. No task, command, or credentials. */
export class SyntheticTunnelReplay {
  readonly #scope:TunnelScope;
  readonly #expiresAt:number;
  readonly #limit:number;
  #frames:Frame[]=[];
  #latest=0;
  #clock:number;
  #expired=false;

  constructor(scope:TunnelScope,openedAt:number,ttlMs=180_000,limit=16){
    if(![scope.tenant,scope.actor,scope.nodeId,scope.leaseId].every(boundedId)||!sequence(openedAt)||
      !Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>180_000||!Number.isSafeInteger(openedAt+ttlMs)||
      !Number.isSafeInteger(limit)||limit<1||limit>64)throw Error('synthetic tunnel binding');
    this.#scope={tenant:scope.tenant,actor:scope.actor,nodeId:scope.nodeId,leaseId:scope.leaseId};
    this.#expiresAt=openedAt+ttlMs;this.#limit=limit;this.#clock=openedAt;
  }
  #preflight(scope:TunnelScope,now:number):'scope'|'expired'|'invalid'|undefined{
    const bound=this.#scope;
    if(scope.tenant!==bound.tenant||scope.actor!==bound.actor||scope.nodeId!==bound.nodeId||scope.leaseId!==bound.leaseId)return 'scope';
    if(this.#expired)return 'expired';
    if(!sequence(now)||now<this.#clock)return 'invalid';
    this.#clock=now;
    if(now>=this.#expiresAt){this.#expired=true;return 'expired';}
  }
  push(scope:TunnelScope,now:number,seq:unknown,status:unknown):PushResult{
    const failure=this.#preflight(scope,now);
    if(failure)return failure;
    if(!sequence(seq)||seq<1||(status!=='idle'&&status!=='busy'))return 'invalid';
    if(seq<=this.#latest){
      const frame=this.#frames.find(item=>item.seq===seq);
      return frame?(frame.status===status?'duplicate':'conflict'):'stale';
    }
    if(seq!==this.#latest+1)return 'gap';
    this.#latest=seq;this.#frames.push({seq,status});
    if(this.#frames.length>this.#limit)this.#frames.shift();
    return 'accepted';
  }
  read(scope:TunnelScope,now:number,after:unknown):ReadResult{
    const failure=this.#preflight(scope,now);
    if(failure)return {kind:failure};
    if(!sequence(after))return {kind:'invalid'};
    if(after>this.#latest)return {kind:'ahead'};
    if(after<(this.#frames[0]?.seq??1)-1)return {kind:'reset-required'};
    return {kind:'ok',frames:this.#frames.filter(item=>item.seq>after).map(item=>({...item})),nextAfter:this.#latest};
  }
}

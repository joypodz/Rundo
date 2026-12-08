import {createCipheriv,createDecipheriv,createSecretKey,randomBytes,type KeyObject} from 'node:crypto';
import {z} from '../../../../../apps/server/test-dependencies.ts';
import {Principal} from '../../../../../apps/server/test-dependencies.ts';

const time=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const ref=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const hex=(length:number)=>z.string().regex(new RegExp('^[0-9a-f]{'+length+'}$'));
const Permit=z.strictObject({
  id:z.uuid(),principal:Principal,workspaceId:ref,taskId:ref,actionDigest:hex(64),issuedAt:time,expiresAt:time,
});
const prefix=Buffer.from('rundo-fixture-'),maxTtl=120_000,maxUses=32;
const payloadLength=prefix.length+32;
const Envelope=z.strictObject({v:z.literal(1),keyId:ref,nonce:hex(24),ciphertext:hex(payloadLength*2),tag:hex(32)});
const deny=()=>Error('模拟凭据许可无效或已消费');
type Permit=z.infer<typeof Permit>;
const context=(permit:Permit,keyId:string)=>Buffer.from(JSON.stringify([
  'rundo/mock-credential/v1',keyId,permit.id,permit.principal.tenant,permit.principal.actor,permit.workspaceId,
  permit.taskId,permit.actionDigest,permit.issuedAt,permit.expiresAt,
]));
function synthetic(raw:Buffer){
  if(raw.length!==payloadLength||!raw.subarray(0,prefix.length).equals(prefix))return false;
  for(const byte of raw.subarray(prefix.length))if(!(byte>=48&&byte<=57)&&!(byte>=97&&byte<=102))return false;
  return true;
}

/** One-process synthetic credential proof, not a real key store or injection path. */
export class MockCredentialEnvelope {
  private key:KeyObject|undefined;
  private readonly keyId:string;
  private readonly used=new Set<string>();
  private readonly now:()=>number;
  constructor(keyId:string,fixtureKey:Buffer,now=Date.now){
    if(fixtureKey.length!==32||!ref.safeParse(keyId).success)throw deny();
    this.key=createSecretKey(fixtureKey);this.keyId=keyId;this.now=now;
  }
  private validate(rawPermit:unknown){
    const permit=Permit.safeParse(rawPermit),now=this.now();
    if(!this.key||!permit.success||!time.safeParse(now).success||
      permit.data.issuedAt>now||permit.data.expiresAt<=now||
      permit.data.expiresAt-permit.data.issuedAt>maxTtl||this.used.has(permit.data.id)||this.used.size>=maxUses)
      throw deny();
    return {permit:permit.data,key:this.key};
  }
  seal(rawPermit:unknown,payload:Buffer){
    const {permit,key}=this.validate(rawPermit);
    if(!synthetic(payload))throw deny(); // Only synthetic bytes; never handle a live API credential.
    const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(context(permit,this.keyId));
    const ciphertext=Buffer.concat([cipher.update(payload),cipher.final()]);
    return {v:1 as const,keyId:this.keyId,nonce:nonce.toString('hex'),ciphertext:ciphertext.toString('hex'),
      tag:cipher.getAuthTag().toString('hex')};
  }
  async use<T>(rawEnvelope:unknown,expectedPermit:unknown,fixture:(payload:Buffer)=>T|Promise<T>):Promise<T>{
    const {permit,key}=this.validate(expectedPermit);
    const envelope=Envelope.safeParse(rawEnvelope);
    if(!envelope.success||envelope.data.keyId!==this.keyId)throw deny();
    const {nonce,ciphertext,tag}=envelope.data;
    let tentative:Buffer|undefined,tail:Buffer|undefined,plaintext:Buffer|undefined;
    try{
      try{
        const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(nonce,'hex'));
        decipher.setAAD(context(permit,this.keyId));
        decipher.setAuthTag(Buffer.from(tag,'hex'));
        tentative=decipher.update(Buffer.from(ciphertext,'hex'));
        tail=decipher.final();
      }catch{throw deny();}
      plaintext=Buffer.concat([tentative,tail]);
      if(!synthetic(plaintext))throw deny();
      // Consume before invoking asynchronous code; an ambiguous callback never
      // authorizes a second use inside this process.
      this.used.add(permit.id);
      return await fixture(plaintext);
    }finally{tentative?.fill(0);tail?.fill(0);plaintext?.fill(0);}
  }
  close(){this.key=undefined;}
}

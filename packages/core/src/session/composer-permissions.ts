/** Only the pinned Codex bridge has these semantics. Never interpret another
 * provider's setting called "mode" or its translated labels as permissions. */
const codexModes=Object.freeze({ask:'workspace-write',auto:'agent',full:'agent-full-access'});
export type ComposerPermission=keyof typeof codexModes;

// The tested dist/index.js is also shipped verbatim in the standalone CLI.
// Revalidate its policy mappings before updating this pin.
export const codexPermissionBridge=Object.freeze({
  name:'@agentclientprotocol/codex-acp',version:'2.13.0',bytes:2351389,
  sha256:'a1c465ed2667750c1edf30dd459889bb975f7e011a48ea5f64463687ffe4a23b',
});

export function supportsCodexPermissions(pinned:boolean,info?:{name:string;version:string}|null){
  return pinned&&info?.name===codexPermissionBridge.name&&info.version===codexPermissionBridge.version;
}

export function codexMode(permission:ComposerPermission){
  if(!Object.hasOwn(codexModes,permission))throw Error('未知审批方式');
  return codexModes[permission];
}

/** Validate the actual SDK options on discovery, after configuration changes,
 * and at the point of use. Profiles outside the standard sandbox group are
 * not interchangeable with a built-in preset. */
export function codexPermissions(raw:unknown){
  if(!Array.isArray(raw)||raw.length>16)return;
  const modes=raw.filter(item=>item?.configId==='mode');
  const [mode]=modes;
  if(modes.length!==1||mode.type!=='select'||mode.category!=='mode'||
    !Array.isArray(mode.options)||mode.options.length>48)return;
  const groups=mode.options.filter((item:unknown)=>item&&typeof item==='object'&&'groupId' in item);
  const standard=groups.filter((item:{groupId:string})=>item.groupId==='sandbox-modes');
  if(groups.length&&(groups.length!==mode.options.length||standard.length!==1))return;
  const choices=groups.length?standard[0].options:mode.options;
  if(!Array.isArray(choices)||choices.length>48)return;
  const ids=new Set<string>();
  for(const option of choices){
    if(typeof option?.value!=='string'||ids.has(option.value))return;
    ids.add(option.value);
  }
  const allowed=(Object.keys(codexModes) as ComposerPermission[]).filter(p=>ids.has(codexModes[p]));
  return {allowed,current:allowed.find(p=>codexModes[p]===mode.currentValue)};
}

/** Full access always needs the dedicated confirmation for this exact launch.
 * The normal approval digest also includes the permission in its sealed JSON. */
export function confirmComposerAccess(permission:ComposerPermission|undefined,confirmation:unknown,local:boolean){
  return permission==='full'?local&&confirmation==='full':confirmation===undefined;
}

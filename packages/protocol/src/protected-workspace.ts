const sealedNames=new Set(['.git','.ssh','.aws','.gnupg','.config','.kube','.codex','.agents','.netrc','.npmrc','.pypirc']);
export function protectedWorkspaceSegment(name:string){
  const lower=name.normalize('NFKC').toLowerCase();
  return sealedNames.has(lower)||lower==='.env'||lower.startsWith('.env.')||lower.startsWith('.rundo')||
    /^[.](?:bashrc|bash_profile|zprofile|zshrc|zshenv|profile|gitconfig)$/.test(lower);
}

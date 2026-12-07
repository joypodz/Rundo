export const codexEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => [
  'PATH','HOME','USER','LANG','LC_ALL','TERM','TMPDIR','CODEX_HOME','OPENAI_API_KEY','CODEX_API_KEY'
].includes(k)));

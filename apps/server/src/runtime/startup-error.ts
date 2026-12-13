const messages={
  CONFIG_MISSING:'找不到 server.json。请在创建配置的终端运行，或将 RUNDO_HOME 设为之前的配置目录。',
  CONFIG_ACCESS:'server.json 必须是当前用户可读的私有普通文件（0600），并使用没有符号链接的绝对路径。',
  CONFIG_JSON:'server.json 不是有效的 UTF-8 JSON。请检查文件内容和格式。',
  CONFIG_FIELDS:'server.json 的字段无效。请检查 directory、owner、tenant、port 和 Agent 设置。',
  ENVIRONMENT:'运行配置不正确。先检查 RUNDO_HOME、RUNDO_DAEMON_DIR 是否冲突，再核对端口、数据库和私有 config.json。',
  REDIS_LOCAL:'当前配置启用了 Redis 共享唤醒。单机 SQLite 不需要 Redis；需要共享唤醒时请改用 PostgreSQL 生产入口。',
  WORKSPACE_PATH:'agent.root 不是可用的物理工作区目录。进入测试目录，用 pwd -P 取得绝对路径。',
  AGENT_PATH:'agent.executable 不是可执行的物理文件路径，或文件允许组用户写入。请核对 Node 或已登记的适配器路径。',
  AGENT_SEARCH:'agent.searchPath 必须指向实际存在且不可被组用户写入的物理目录；不需要时可省略。',
  TOKEN_MISSING:'配置目录缺少 local.token。确认 RUNDO_HOME 指向原来的目录；仅在首次配置时运行 CLI 的 daemon init。',
  TOKEN_INVALID:'local.token 或其目录不符合私有访问要求。请核对目录 0700、令牌文件 0600 及所有者；不要公开令牌。',
  DATABASE_CONFIG:'单机入口只接受运行端私有目录中的 SQLite。请检查 RUNDO_DB_URL，或留空使用默认 SQLite。',
  DATABASE_OPEN:'无法打开私有 SQLite 文件。请检查文件所有者、权限及是否使用了链接。',
  PLUGINS:'无法安全加载明确配置的本机插件目录。验收 Codex 不需要插件。',
  PORT_IN_USE:'配置的端口已被占用。可停止旧服务，或把 port 设为 0 自动选一个空闲端口。',
  LISTENER:'无法打开本机回环监听。请检查端口和本机权限。',
  STARTUP_UNKNOWN:'当前阶段未能启动。可用 rundo doctor 或为原开发命令加 --doctor 查看配置检查结果。',
} as const;
export type StartupCode=keyof typeof messages;

export class LocalStartupFailure extends Error {
  readonly code:StartupCode;
  constructor(code:StartupCode){super(messages[code]);this.code=code;}
}
export function errorCode(error:unknown){
  return error instanceof Error&&'code' in error?error.code:undefined;
}
export async function startupStep<T>(code:StartupCode,work:()=>T|Promise<T>){
  try{return await work();}
  catch(error){
    if(error instanceof LocalStartupFailure)throw error;
    throw new LocalStartupFailure(code);
  }
}
export function reportStartup(prefix:string,error:unknown){
  const failure=error instanceof LocalStartupFailure?error:new LocalStartupFailure('STARTUP_UNKNOWN');
  // Never emit raw exception messages from configuration, filesystem, database or Agent.
  console.error(prefix+' ['+failure.code+'] '+messages[failure.code]);
  process.exitCode=1;
}

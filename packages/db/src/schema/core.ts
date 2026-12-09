import {sql} from 'drizzle-orm';
import {boolean,check,foreignKey,index,integer,jsonb,numeric,pgSchema,text,timestamp,unique,uuid} from 'drizzle-orm/pg-core';

// This is deliberately separate from the existing optional PostgreSQL preview ledger.
// Merely starting the SQLite/default preview never creates or changes this schema.
export const core=pgSchema('rundo_core_v18');
export const runtime=core.enum('agent_runtime',['local','cloud','both']);
export const nodeStatus=core.enum('node_status',['online','offline']);
export const sessionMode=core.enum('session_mode',['observe','readonly','interactive','autonomous']);
export const sessionStatus=core.enum('session_status',['planning','running','waiting_approval','suspended','completed','cancelled','failed']);
export const eventType=core.enum('session_event_type',['prompt','plan','semantic_step','thought','tool_call','approval','output','error']);
export const approvalStatus=core.enum('approval_status',['pending','approved','rejected','expired']);
export const riskLevel=core.enum('risk_level',['low','medium','high','critical']);
const date=(name:string)=>timestamp(name,{withTimezone:true});
const created=()=>date('created_at').notNull().defaultNow();

export const users=core.table('users',{
  id:uuid().primaryKey(),
  feishuOpenId:text('feishu_open_id'),
  slackUserId:text('slack_user_id'),
  telegramChatId:text('telegram_chat_id'),
  orchestrationEnabled:boolean('orchestration_enabled').notNull().default(false),
  defaultRootAgent:text('default_root_agent'),
  dailyBudgetUsd:numeric('daily_budget_usd',{precision:12,scale:2}),
  createdAt:created(),
},t=>[check('core_users_nonnegative_budget',sql`${t.dailyBudgetUsd} >= 0 AND ${t.dailyBudgetUsd} <> 'NaN'::numeric`)]);

export const agentProviders=core.table('agent_providers',{
  id:uuid().primaryKey(),
  userId:uuid('user_id').notNull().references(()=>users.id),
  agentName:text('agent_name').notNull(),
  displayName:text('display_name').notNull(),
  runtime:runtime().notNull(),
  driver:text().notNull(),
  manifest:jsonb().$type<Record<string,unknown>>().notNull(),
  // No plaintext credential or key goes in the persisted envelope.
  encryptedAuthConfig:jsonb('encrypted_auth_config').$type<{keyId:string;nonce:string;ciphertext:string}>(),
  authVerified:boolean('auth_verified').notNull().default(false),
  enabledAsWorker:boolean('enabled_as_worker').notNull().default(false),
  createdAt:created(),
},t=>[unique('core_agent_owner_name').on(t.userId,t.agentName)]);

export const nodes=core.table('nodes',{
  id:uuid().primaryKey(),
  userId:uuid('user_id').notNull().references(()=>users.id),
  machineId:text('machine_id').notNull(),
  name:text().notNull(),
  os:text().notNull(),
  capabilities:jsonb().$type<Record<string,unknown>>().notNull(),
  status:nodeStatus().notNull().default('offline'),
  lastHeartbeatAt:date('last_heartbeat_at'),
},t=>[unique('core_node_owner_machine').on(t.userId,t.machineId),unique('core_node_owner_id').on(t.userId,t.id)]);

export const sessions=core.table('sessions',{
  id:uuid().primaryKey(),
  rootThreadId:text('root_thread_id').notNull(),
  projectId:text('project_id'),
  parentSessionId:uuid('parent_session_id'),
  depth:integer().notNull().default(0),
  userId:uuid('user_id').notNull().references(()=>users.id),
  nodeId:uuid('node_id'),
  agentName:text('agent_name').notNull(),
  mode:sessionMode().notNull(),
  status:sessionStatus().notNull().default('planning'),
  leaseExpiresAt:date('lease_expires_at'),
  createdAt:created(),
},t=>[
  unique('core_session_owner_id').on(t.userId,t.id),
  foreignKey({name:'core_session_owner_parent',columns:[t.userId,t.parentSessionId],foreignColumns:[t.userId,t.id]}),
  foreignKey({name:'core_session_owner_node',columns:[t.userId,t.nodeId],foreignColumns:[nodes.userId,nodes.id]}),
  check('core_session_depth',sql`(${t.depth}=0 AND ${t.parentSessionId} IS NULL) OR (${t.depth} BETWEEN 1 AND 2 AND ${t.parentSessionId} IS NOT NULL AND ${t.parentSessionId}<>${t.id})`),
  index('core_session_owner_thread').on(t.userId,t.rootThreadId),index('core_session_lease').on(t.leaseExpiresAt),
]);

export const sessionEvents=core.table('session_events',{
  id:uuid().primaryKey(),
  sessionId:uuid('session_id').notNull().references(()=>sessions.id),
  traceId:text('trace_id').notNull(),
  eventType:eventType('event_type').notNull(),
  payload:jsonb().$type<Record<string,unknown>>().notNull(),
  createdAt:created(),
},t=>[index('core_session_event_order').on(t.sessionId,t.createdAt,t.id)]);

export const approvals=core.table('approvals',{
  id:uuid().primaryKey(),
  sessionId:uuid('session_id').notNull().references(()=>sessions.id),
  category:text().notNull(),
  action:jsonb().$type<Record<string,unknown>>().notNull(),
  diffPreview:text('diff_preview'),
  riskLevel:riskLevel('risk_level').notNull(),
  status:approvalStatus().notNull().default('pending'),
  resolvedByChannel:text('resolved_by_channel'),
  createdAt:created(),
},t=>[index('core_approval_by_state').on(t.sessionId,t.status)]);

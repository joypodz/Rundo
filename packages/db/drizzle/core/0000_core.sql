CREATE SCHEMA "rundo_core_v18";
--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."approval_status" AS ENUM('pending', 'approved', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."session_event_type" AS ENUM('prompt', 'plan', 'semantic_step', 'thought', 'tool_call', 'approval', 'output', 'error');--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."node_status" AS ENUM('online', 'offline');--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."risk_level" AS ENUM('low', 'medium', 'high', 'critical');--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."agent_runtime" AS ENUM('local', 'cloud', 'both');--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."session_mode" AS ENUM('observe', 'readonly', 'interactive', 'autonomous');--> statement-breakpoint
CREATE TYPE "rundo_core_v18"."session_status" AS ENUM('planning', 'running', 'waiting_approval', 'suspended', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "rundo_core_v18"."agent_providers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"agent_name" text NOT NULL,
	"display_name" text NOT NULL,
	"runtime" "rundo_core_v18"."agent_runtime" NOT NULL,
	"driver" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"encrypted_auth_config" jsonb,
	"auth_verified" boolean DEFAULT false NOT NULL,
	"enabled_as_worker" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_agent_owner_name" UNIQUE("user_id","agent_name")
);
--> statement-breakpoint
CREATE TABLE "rundo_core_v18"."approvals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"category" text NOT NULL,
	"action" jsonb NOT NULL,
	"diff_preview" text,
	"risk_level" "rundo_core_v18"."risk_level" NOT NULL,
	"status" "rundo_core_v18"."approval_status" DEFAULT 'pending' NOT NULL,
	"resolved_by_channel" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rundo_core_v18"."nodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"machine_id" text NOT NULL,
	"name" text NOT NULL,
	"os" text NOT NULL,
	"capabilities" jsonb NOT NULL,
	"status" "rundo_core_v18"."node_status" DEFAULT 'offline' NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	CONSTRAINT "core_node_owner_machine" UNIQUE("user_id","machine_id"),
	CONSTRAINT "core_node_owner_id" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "rundo_core_v18"."session_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"trace_id" text NOT NULL,
	"event_type" "rundo_core_v18"."session_event_type" NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rundo_core_v18"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"root_thread_id" text NOT NULL,
	"project_id" text,
	"parent_session_id" uuid,
	"depth" integer DEFAULT 0 NOT NULL,
	"user_id" uuid NOT NULL,
	"node_id" uuid,
	"agent_name" text NOT NULL,
	"mode" "rundo_core_v18"."session_mode" NOT NULL,
	"status" "rundo_core_v18"."session_status" DEFAULT 'planning' NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_session_owner_id" UNIQUE("user_id","id"),
	CONSTRAINT "core_session_depth" CHECK (("rundo_core_v18"."sessions"."depth"=0 AND "rundo_core_v18"."sessions"."parent_session_id" IS NULL) OR ("rundo_core_v18"."sessions"."depth" BETWEEN 1 AND 2 AND "rundo_core_v18"."sessions"."parent_session_id" IS NOT NULL AND "rundo_core_v18"."sessions"."parent_session_id"<>"rundo_core_v18"."sessions"."id"))
);
--> statement-breakpoint
CREATE TABLE "rundo_core_v18"."users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"feishu_open_id" text,
	"slack_user_id" text,
	"telegram_chat_id" text,
	"orchestration_enabled" boolean DEFAULT false NOT NULL,
	"default_root_agent" text,
	"daily_budget_usd" numeric(12, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_users_nonnegative_budget" CHECK ("rundo_core_v18"."users"."daily_budget_usd" >= 0 AND "rundo_core_v18"."users"."daily_budget_usd" <> 'NaN'::numeric)
);
--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."agent_providers" ADD CONSTRAINT "agent_providers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "rundo_core_v18"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."approvals" ADD CONSTRAINT "approvals_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "rundo_core_v18"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."nodes" ADD CONSTRAINT "nodes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "rundo_core_v18"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."session_events" ADD CONSTRAINT "session_events_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "rundo_core_v18"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "rundo_core_v18"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."sessions" ADD CONSTRAINT "core_session_owner_parent" FOREIGN KEY ("user_id","parent_session_id") REFERENCES "rundo_core_v18"."sessions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rundo_core_v18"."sessions" ADD CONSTRAINT "core_session_owner_node" FOREIGN KEY ("user_id","node_id") REFERENCES "rundo_core_v18"."nodes"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "core_approval_by_state" ON "rundo_core_v18"."approvals" USING btree ("session_id","status");--> statement-breakpoint
CREATE INDEX "core_session_event_order" ON "rundo_core_v18"."session_events" USING btree ("session_id","created_at","id");--> statement-breakpoint
CREATE INDEX "core_session_owner_thread" ON "rundo_core_v18"."sessions" USING btree ("user_id","root_thread_id");--> statement-breakpoint
CREATE INDEX "core_session_lease" ON "rundo_core_v18"."sessions" USING btree ("lease_expires_at");
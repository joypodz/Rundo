export type Route = { channel: string; account: string; conversation: string; thread: string; sender: string };
export type Incoming = { route: Route; messageId: string; text: string };
export type Result = { summary: string; status?: string; diff?: string; artifact?: string; verification: string };
export type Task = { id: string; prompt: string; executor: string; route: string; retry_of: string | null; state: string; token: string | null; session: string | null; result: string | null; error: string | null; cancel_requested: number; lease_until: number | null; created_at: number };
export type FollowupInput = { eventId: string; text: string };
export interface Executor {
  timeoutMs?: number;
  capabilities: { cancellation: boolean; interactiveApproval: boolean; resume: boolean; followups?: true };
  run(task: Task, context: { signal: AbortSignal; onSession(id: string): void; readFollowups?: () => FollowupInput[] }): Promise<Result>;
}
export interface Channel {
  normalize(input: unknown): Incoming;
  deliver(route: Route, message: { id: string; text: string }): Promise<void>;
}

export interface WorkerStore {
  recover(): number;
  claim(leaseMs: number): Task | undefined;
  heartbeat(id: string, token: string, leaseMs: number): boolean;
  get(id: string): Task | undefined;
  session(id: string, token: string, session: string): void;
  readFollowups(id: string, token: string): FollowupInput[];
  finish(id: string, token: string, state: 'succeeded'|'failed'|'cancelled', result: Result|null,
    error: string|null, readFollowups?: Iterable<string>): void;
}

export const routeKey = (r: Route) => JSON.stringify([r.channel,r.account,r.conversation,r.thread,r.sender]);

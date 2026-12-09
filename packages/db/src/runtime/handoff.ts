import type {HandoffPort,HandoffPlan} from '@rundo/core';

export type SqliteHandoffAuthority=Readonly<{
  // These callbacks are supplied by an authenticated server adapter, not by a tool or request body.
  authorize(plan:HandoffPlan):Readonly<{sourceDriverId:string;targetDriverId:string}>|undefined;
  retire: HandoffPort['retire'];
}>;

export const sqliteHandoffMigration=`
CREATE TABLE IF NOT EXISTS runtime_handoffs (
  source_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id),
  source_attempt TEXT NOT NULL,
  plan_digest TEXT NOT NULL,
  fence TEXT NOT NULL UNIQUE,
  target_driver TEXT NOT NULL,
  successor_id TEXT UNIQUE REFERENCES runtime_tasks(id),
  retirement_receipt TEXT,
  context_json TEXT,
  CHECK ((successor_id IS NULL AND retirement_receipt IS NULL AND context_json IS NULL) OR
    (successor_id IS NOT NULL AND retirement_receipt IS NOT NULL AND context_json IS NOT NULL))
) WITHOUT ROWID;`;

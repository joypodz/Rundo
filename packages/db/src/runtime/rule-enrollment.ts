// Only an upgraded, correctly bound worker may open a private first-turn start.
// The permit lives for less than its BEGIN IMMEDIATE transaction: other processes,
// including an older binary on the same database, never observe permit=1.
export const ruleEnrollmentMigration=`
CREATE TABLE IF NOT EXISTS runtime_rule_enrollments(
  task_id TEXT PRIMARY KEY REFERENCES runtime_tasks(id) ON DELETE CASCADE,
  empty_snapshot INTEGER NOT NULL CHECK(empty_snapshot IN(0,1)),
  workspace TEXT,revision TEXT,
  permit INTEGER NOT NULL DEFAULT 0 CHECK(permit IN(0,1)),
  prompt_spent INTEGER NOT NULL DEFAULT 0 CHECK(prompt_spent IN(0,1))
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS runtime_rule_claim_guard BEFORE UPDATE OF state ON runtime_tasks
WHEN OLD.state='queued' AND NEW.state='submitting'
  AND EXISTS(SELECT 1 FROM runtime_memory_submission m WHERE m.task_id=OLD.id)
  AND NOT EXISTS(SELECT 1 FROM runtime_rule_enrollments p WHERE p.task_id=OLD.id AND (p.empty_snapshot=1 OR p.permit=1))
BEGIN SELECT RAISE(IGNORE); END;
`;
export const runnableRulesSql=`(NOT EXISTS(SELECT 1 FROM runtime_memory_submission m WHERE m.task_id=t.id)
  OR EXISTS(SELECT 1 FROM runtime_rule_enrollments p WHERE p.task_id=t.id AND
    (p.empty_snapshot=1 OR (t.tenant=? AND t.actor=? AND p.workspace=? AND p.revision=?))))`;

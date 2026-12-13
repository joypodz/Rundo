export const operatorControlTable=(name:'runtime_operator_controls'|'rundo_runtime_operator_controls')=>`CREATE TABLE IF NOT EXISTS ${name}(
  tenant TEXT NOT NULL,actor TEXT NOT NULL,revision INTEGER NOT NULL,
  pause_starts INTEGER NOT NULL CHECK(pause_starts IN (0,1)),channels TEXT NOT NULL,
  PRIMARY KEY(tenant,actor))`;
export const postgresOperatorControlMigration=operatorControlTable('rundo_runtime_operator_controls');

// Both backends reserve the same scoped columns; SQLite Web consumption is separately opt-in.
const fields=`
  tenant TEXT NOT NULL CHECK(length(tenant) BETWEEN 1 AND 128),
  actor TEXT NOT NULL CHECK(length(actor) BETWEEN 1 AND 128),
  workspace TEXT NOT NULL CHECK(length(workspace) BETWEEN 1 AND 128),
  id TEXT NOT NULL CHECK(length(id)=36),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 2000),
  created_at BIGINT NOT NULL CHECK(created_at>=0),
  PRIMARY KEY(tenant,actor,workspace,id)`;
export const sqliteRuntimeMemoryMigration=`CREATE TABLE IF NOT EXISTS runtime_memories(${fields}) WITHOUT ROWID;`;
export const postgresRuntimeMemoryMigration=`CREATE TABLE IF NOT EXISTS rundo_runtime_memories(${fields});`;

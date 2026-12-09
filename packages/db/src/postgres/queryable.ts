/** Minimal PostgreSQL query interface accepted by the runtime repositories. */
export interface Queryable {
  query<Row extends Record<string,unknown>>(sql:string,params:unknown[]):Promise<{rows:Row[]}>;
}

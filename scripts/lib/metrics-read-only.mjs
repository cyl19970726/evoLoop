import pg from "pg";
import { assertReadOnlySql } from "../scheduling-metrics.mjs";

export async function withReadOnlyMetrics(databaseUrl, read, { consistentSnapshot = false } = {}) {
  const client = new pg.Client({
    connectionString: databaseUrl, connectionTimeoutMillis: 10_000, query_timeout: 30_000, statement_timeout: 30_000,
  });
  await client.connect();
  try {
    await client.query(consistentSnapshot
      ? "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
      : "BEGIN TRANSACTION READ ONLY");
    const result = await read(async (sql, params) => {
      assertReadOnlySql(sql);
      return (await client.query(sql, params)).rows;
    });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    await client.end();
  }
}

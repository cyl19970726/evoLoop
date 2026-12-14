import "../../../scripts/test-database-guard.mjs";
import pg from "pg";
import { pgSessionAttentionStore, SessionAttentionPump } from "../../../apps/coordinator/src/session-attention/pump.ts";

const [schema, projectId, sessionId, recipient] = process.argv.slice(2);
if (!schema || !/^el_pfgate_[a-f0-9]{16}$/.test(schema) || !projectId || !sessionId || !recipient) {
  throw new Error("The isolated schema, project, source Session and requirements Session are required");
}
const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${schema}` });
try {
  const store = pgSessionAttentionStore(pool);
  let postAttempts = 0;
  await new SessionAttentionPump({
    store: { ...store, open: async days => (await store.open(days)).filter(item => item.projectId === projectId && item.sessionId === sessionId) },
    canWrite: () => true,
    requirementsSessions: async () => [{ sessionId: recipient, actorId: "named-requirements" }],
    post: async () => {
      postAttempts++;
      return { ok: false, reason: "UNEXPECTED_RESTART_POST" };
    },
    onError: error => { throw error; },
  }).tick();
  console.log(JSON.stringify({ postAttempts }));
} finally {
  await pool.end();
}

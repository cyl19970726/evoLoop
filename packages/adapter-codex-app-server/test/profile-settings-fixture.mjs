/**
 * The execution-profile part of codex-cli 0.170.0, as measured against the real App Server with a fake model (2026-12-19):
 * - thread/resume on a loaded Thread answers with the settings it already has and changes nothing;
 * - thread/resume on an unloaded Thread loads it with the requested settings;
 * - thread/settings/update changes a loaded Thread (idle or systemError) at once, keeps its status, and is refused
 *   with -32600 for an unloaded Thread or without the experimental API;
 * - a failed Turn leaves the Thread in systemError until the next turn/start.
 * argv[2] is JSON: { status, model, effort, sandbox, update, turn }. `update`: ok | lost | lost-applied | unsupported | invalid.
 */
import { createInterface } from "node:readline";

const options = { status: "idle", model: "old-model", effort: null, sandbox: "dangerFullAccess", update: "ok", turn: null, ...JSON.parse(process.argv[2] ?? "{}") };
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const identity = { id: "thread-owned", sessionId: "thread-owned", cwd: "/tmp/evoloop-fixture" };
const state = { status: options.status, model: options.model, effort: options.effort, sandbox: options.sandbox, approval: options.sandbox === "dangerFullAccess" ? "never" : "on-request" };
const counts = { resumes: 0, updates: 0, starts: 0 };
let update = options.update;
const lastTurn = options.turn ?? (options.status === "systemError" ? { id: "turn-1", status: "failed", completedAt: 1797699660 }
  : options.status === "active" ? { id: "turn-1", status: "inProgress", completedAt: null } : { id: "turn-1", status: "completed", completedAt: 1797699660 });
const thread = () => ({ ...identity, model: state.model, reasoningEffort: state.effort, status: { type: state.status, activeFlags: [] } });

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialized") continue;
  if (method === "initialize") { send({ id, result: { userAgent: "fixture", platformFamily: "unix" } }); continue; }
  if (method === "thread/read") { send({ id, result: { thread: thread(), counts, update: { ...state } } }); continue; }
  if (method === "thread/turns/list") { send({ id, result: { data: [lastTurn], nextCursor: null } }); continue; }
  if (method === "thread/resume") {
    counts.resumes++;
    if (state.status === "notLoaded") {
      state.status = "idle"; if (params.model) state.model = params.model;
      state.sandbox = params.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly"; state.approval = params.approvalPolicy;
    }
    send({ id, result: { thread: thread(), model: state.model, reasoningEffort: state.effort, modelProvider: "openai", cwd: identity.cwd, approvalPolicy: state.approval,
      sandbox: state.sandbox === "dangerFullAccess" ? { type: "dangerFullAccess" } : { type: "readOnly", networkAccess: false } } });
    continue;
  }
  if (method === "thread/settings/update") {
    counts.updates++;
    if (update === "unsupported") { send({ id, error: { code: -32600, message: "thread/settings/update requires experimentalApi capability" } }); continue; }
    if (update === "invalid") { send({ id, error: { code: -32602, message: "Invalid params: model is not available" } }); continue; }
    if (state.status === "notLoaded") { send({ id, error: { code: -32600, message: `thread not found: ${params.threadId}` } }); continue; }
    if (update === "lost") { update = "ok"; continue; }
    if (params.model) state.model = params.model;
    if (params.effort) state.effort = params.effort;
    if (params.sandboxPolicy?.type === "dangerFullAccess") state.sandbox = "dangerFullAccess";
    if (params.approvalPolicy) state.approval = params.approvalPolicy;
    if (update === "lost-applied") { update = "ok"; continue; }
    send({ id, result: {} }); continue;
  }
  if (method === "turn/start") { counts.starts++; state.status = "active"; send({ id, result: { turn: { id: "turn-2", status: "inProgress" } } }); continue; }
  send({ id, error: { code: -32601, message: "unknown fixture method" } });
}

// Commands of an own Session as real processes, for the tests of what is stopped and what goes on: each start of one writes down its process, and what a
// test leaves at work is ended after it. The engine is the stand-in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach } from "node:test";
import { at, ok, origin, projectId, rows, tokens, until } from "./own-session-harness.js";

/** With when it started: an id is given to somebody else once its process is gone. */
const startOf = (pid: number) => { try { const [stat, ...start] = execFileSync("/bin/ps", ["-o", "stat=,lstart=", "-p", String(pid)]).toString().trim().split(/\s+/); return stat!.startsWith("Z") ? "" : start.join(" "); } catch { return ""; } };
const begun: Array<{ pid: number; start: string }> = [];
export const alive = ({ pid, start }: { pid: number; start: string }) => startOf(pid) === start;
export const outOfReach = (pid: number | null) => pid === null ? rmSync(at("out-of-reach"), { force: true }) : writeFileSync(at("out-of-reach"), String(pid));
afterEach(() => { outOfReach(null); for (const one of begun.splice(0)) if (alive(one)) try { process.kill(-one.pid, "SIGKILL"); } catch { /* it ended meanwhile */ } });

let number = 0;
/** What the agent's next command does; each start of it writes down its process. */
export const command = (does: string) => {
  const file = at(`stop-${number += 1}.pids`);
  writeFileSync(at("command.sh"), `echo $$ >> '${file}'; ${does}`);
  // Only what is written to its end: the file is there, and empty, before its first line is.
  const all = () => existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1).map(Number) : [];
  return { all, nth: async (n: number) => {
    const pid = (await until("the command runs", async () => all(), value => value.length >= n))[n - 1]!, one = { pid, start: startOf(pid) };
    assert.notEqual(one.start, "", "the command is there"); begun.push(one); return one;
  } };
};
export const server = `exec '${process.execPath}' -e "require('net').createServer().listen(0, '127.0.0.1'); setInterval(() => {}, 1000)"`;

export async function open(text: string, mode: "branch_new" | "talk" = "branch_new") {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode, ...(mode === "talk" ? {} : { repositoryId: "app" }), model: "gpt-6-sol" });
  const view = await until("open", () => ok(`/own-sessions/${id}`), value => value.state === "open");
  return { id, seatId: view.seatId as string, sessionId: view.sessionId as string };
}
export type Session = Awaited<ReturnType<typeof open>>;
export const say = async ({ seatId }: Session, content: string) => { const messageId = randomUUID();
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId, content, whenBusy: "queue" }); return messageId; };
export const turns = async ({ sessionId }: Session, content: string) => (await rows(`SELECT 1 FROM session_message m JOIN session_message_processing p
  ON p.project_id=m.project_id AND p.message_id=m.message_id WHERE m.session_id=$1 AND m.content=$2`, [sessionId, content])).length;
/** What the button does: the running Turn is asked to stop, and it does. */
export async function press({ sessionId }: Session) {
  const running = () => rows<{ message_id: string; processing_id: string; native_turn_id: string; mv: number; pv: number }>(`SELECT p.message_id,p.processing_id,p.native_turn_id,m.version AS mv,p.version AS pv
    FROM session_message_processing p JOIN session_message m USING(project_id,message_id) WHERE p.session_id=$1 AND p.state='running' AND p.native_turn_id IS NOT NULL`, [sessionId]);
  await until("a Turn runs", running, found => found.length === 1);
  await until("the stop is taken", async () => {
    const [turn] = await running();
    const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
      body: JSON.stringify({ type: "session.message.interrupt", operationId: randomUUID(), projectId, messageId: turn!.message_id, sessionId, processingId: turn!.processing_id,
        nativeTurnId: turn!.native_turn_id, expectedMessageVersion: turn!.mv, expectedProcessingVersion: turn!.pv, reason: "使用者按了停下" }) });
    return await reply.json() as { status: string };
  }, value => value.status === "applied");
  await until("the Turn is over", running, found => found.length === 0);
}
export const waitOf = async (messageId: string) => (await rows<{ reason: string | null }>("SELECT blocked_reason AS reason FROM session_message WHERE message_id=$1 OR message_id=(SELECT session_message_id FROM agent_seat_message WHERE message_id=$1)", [messageId]))[0]?.reason ?? null;

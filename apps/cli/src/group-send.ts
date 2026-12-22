// Runs the machine's private group send command for `evoloop group send`, after the send gate let the message through. The command comes from
// EVOLOOP_GROUP_SEND_COMMAND; the conversation is passed as $1 (and EVOLOOP_GROUP_CONVERSATION_ID), never pasted into the command text, and the
// message goes to its standard input.
//
// The send journal keeps, on this machine, what happened to each operation's send: it is written before the command runs and after it ends, so
// that the same operation never runs the command twice, whether the coordinator missed the result or this process stopped half-way.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const TIMEOUT_MS = 120_000;
const lastLine = (text: string): string | null => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1)?.slice(0, 500) ?? null;

export interface GroupSendRun { exitCode: number | null; detail: string | null; /** The command was stopped at the deadline: it may have sent. */ timedOut?: boolean }

export function runGroupSendCommand(command: string, target: { conversationId: string; groupId: string }, text: string, timeoutMs = TIMEOUT_MS): Promise<GroupSendRun> {
  return new Promise(resolve => {
    const child = spawn("/bin/sh", ["-c", command, "evoloop-group-send", target.conversationId], {
      stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, EVOLOOP_GROUP_CONVERSATION_ID: target.conversationId, EVOLOOP_GROUP_ID: target.groupId },
    });
    let out = "", err = "", settled = false;
    const finish = (result: GroupSendRun) => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish({ exitCode: null, detail: `发送命令 ${timeoutMs / 1000} 秒没有结束，已停止；群里是否已发出要人工核对`, timedOut: true }); }, timeoutMs);
    child.stdout.on("data", chunk => { out = (out + chunk).slice(-4000); });
    child.stderr.on("data", chunk => { err = (err + chunk).slice(-4000); });
    child.on("error", error => finish({ exitCode: null, detail: error.message.slice(0, 500) }));
    child.on("close", code => finish({ exitCode: code, detail: code === 0 ? lastLine(out) ?? lastLine(err) : lastLine(err) ?? lastLine(out) }));
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}

/**
 * sending: the command was started and has not been seen to end (this process stopped, or another run of the same operation is sending);
 * sent / failed: it ended with exit code 0 / another; uncertain: it was stopped at its deadline and may have sent.
 */
export type GroupSendState = "sending" | "sent" | "failed" | "uncertain";
export interface GroupSendRecord {
  outboundId: string; groupId: string; conversationId: string; textHash: string; state: GroupSendState; detail: string | null;
  /** judged: the gate judged this message; unavailable: the gate could not be reached and the message was sent without it (fail-open). */
  gate: "judged" | "unavailable"; gateError?: string;
  /** Whether the coordinator has the send result. */
  resultRecorded: boolean;
  startedAt: string; endedAt: string | null;
}
export type GroupSendChange = Partial<Pick<GroupSendRecord, "state" | "detail" | "resultRecorded" | "endedAt">>;
export interface GroupSendJournal {
  get(outboundId: string): Promise<GroupSendRecord | null>;
  /** Write the record before the command runs; false when this operation already has one (it was started before). */
  begin(record: GroupSendRecord): Promise<boolean>;
  update(outboundId: string, change: GroupSendChange): Promise<GroupSendRecord>;
  /** The conversation a group was last sent to through the gate, for a send while the gate cannot be reached. */
  target(groupId: string): Promise<string | null>;
  rememberTarget(groupId: string, conversationId: string): Promise<void>;
}
export const groupSendTextHash = (text: string): string => createHash("sha256").update(text).digest("hex");

const fileId = (value: string): string => { if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error("Invalid group send journal id"); return value.toLowerCase(); };
/** One file per operation under `<state dir>/group-send`; the state dir is EVOLOOP_STATE_DIR or ~/.local/state/evoloop/operations. */
export class FileGroupSendJournal implements GroupSendJournal {
  readonly directory: string;
  constructor(stateDirectory?: string) { this.directory = join(resolve(stateDirectory || join(homedir(), ".local", "state", "evoloop", "operations")), "group-send"); }
  private file(outboundId: string): string { return join(this.directory, `${fileId(outboundId)}.json`); }
  private targetFile(groupId: string): string { return join(this.directory, "targets", `${fileId(groupId)}.json`); }
  private async read<T>(file: string): Promise<T | null> {
    try { return JSON.parse(await readFile(file, "utf8")) as T; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  private async replace(file: string, value: unknown): Promise<void> {
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 }); await rename(temporary, file); }
    finally { await rm(temporary, { force: true }); }
  }
  get(outboundId: string): Promise<GroupSendRecord | null> { return this.read<GroupSendRecord>(this.file(outboundId)); }
  async begin(record: GroupSendRecord): Promise<boolean> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    let handle;
    try { handle = await open(this.file(record.outboundId), "wx", 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return false; throw error; }
    try { await handle.writeFile(JSON.stringify(record, null, 2) + "\n"); await handle.sync(); } finally { await handle.close(); }
    return true;
  }
  async update(outboundId: string, change: GroupSendChange): Promise<GroupSendRecord> {
    const saved = await this.get(outboundId);
    if (!saved) throw new Error(`No group send journal entry for ${outboundId}`);
    const next = { ...saved, ...change };
    await this.replace(this.file(outboundId), next);
    return next;
  }
  async target(groupId: string): Promise<string | null> { return (await this.read<{ conversationId?: string }>(this.targetFile(groupId)))?.conversationId ?? null; }
  async rememberTarget(groupId: string, conversationId: string): Promise<void> {
    await mkdir(join(this.directory, "targets"), { recursive: true, mode: 0o700 });
    await this.replace(this.targetFile(groupId), { groupId, conversationId });
  }
}

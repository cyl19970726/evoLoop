// Runs the machine's private group send command for `evoloop group send`, after the send gate let the message through. The command comes from
// EVOLOOP_GROUP_SEND_COMMAND; the conversation is passed as $1 (and EVOLOOP_GROUP_CONVERSATION_ID), never pasted into the command text, and the
// message goes to its standard input.
//
// The send journal keeps, on this machine, what happened to each operation's send: it is written before the gate is asked, claimed once before the
// command runs and written again after it ends, so that the same operation never runs the command twice, whether the coordinator missed the
// result or this process stopped half-way. It is pruned after 14 days, except a send that is uncertain or not yet recorded.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const TIMEOUT_MS = 120_000;
const lastLine = (text: string): string | null => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1)?.slice(0, 500) ?? null;

export interface GroupSendRun {
  exitCode: number | null; detail: string | null;
  /** The command was stopped (at the deadline, or because this CLI was stopped): it may have sent. */ timedOut?: boolean;
  /** This CLI was stopped by this signal while the command ran; the command was stopped with it. */ interrupted?: NodeJS.Signals;
}

/**
 * Run the send command. It runs in its own process group so that at the deadline the whole of it stops, not only /bin/sh: the program sh starts
 * (wechat.py) would otherwise keep running and might still send after the run was reported uncertain. SIGTERM first, SIGKILL after `graceMs`
 * to whoever of it is still there; this process waits until nobody is or the SIGKILL is sent, so a program that ignores SIGTERM is never left
 * behind by an early exit.
 * Its own group is also out of reach of a signal sent to this CLI: when the CLI gets SIGTERM, SIGINT or SIGHUP while the command runs, it stops
 * the group the same way and reports the run as uncertain. A SIGKILL to the CLI cannot be caught: then the command may run on unwatched.
 */
export function runGroupSendCommand(command: string, target: { conversationId: string; groupId: string }, text: string, timeoutMs = TIMEOUT_MS, graceMs = 5_000): Promise<GroupSendRun> {
  return new Promise(resolve => {
    const child = spawn("/bin/sh", ["-c", command, "evoloop-group-send", target.conversationId], {
      stdio: ["pipe", "pipe", "pipe"], detached: true, env: { ...process.env, EVOLOOP_GROUP_CONVERSATION_ID: target.conversationId, EVOLOOP_GROUP_ID: target.groupId },
    });
    let out = "", err = "", settled = false, stopping = false, gone = false;
    // The number of a group is not given out while anybody is left in it. Once nobody is, it may be another program's, and is not signalled again.
    const left = () => { if (!gone) try { process.kill(-child.pid!, 0); } catch { gone = true; } return !gone; };
    const stopGroup = (signal: NodeJS.Signals) => { if (left()) try { process.kill(-child.pid!, signal); } catch { gone = true; } };
    // After sh ended, what it left may end at any time; its output may stay open long after that, held by one that went off on its own.
    const watch = () => { if (!settled && left()) setTimeout(watch, 50).unref(); };
    child.on("exit", watch);
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
    const onSignal = (signal: NodeJS.Signals) => stop({ exitCode: null, detail: `本命令收到 ${signal}，发送程序已一并停止；群里是否已发出要人工核对`, timedOut: true, interrupted: signal });
    const finish = (result: GroupSendRun) => {
      if (settled) return; settled = true; clearTimeout(timer);
      for (const signal of signals) process.off(signal, onSignal);
      resolve(result);
    };
    // Stop the whole group: SIGTERM now, SIGKILL after the grace period; resolve only once nobody is left or the SIGKILL is sent.
    const stop = (result: GroupSendRun) => {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timer);
      stopGroup("SIGTERM");
      const until = Date.now() + graceMs;
      const look = (): void => {
        if (left()) {
          if (Date.now() < until) { setTimeout(look, 50); return; }
          stopGroup("SIGKILL");
        }
        finish(result);
      };
      look();
    };
    for (const signal of signals) process.on(signal, onSignal);
    const timer = setTimeout(() => stop({ exitCode: null, detail: `发送命令 ${timeoutMs / 1000} 秒没有结束，已停止；群里是否已发出要人工核对`, timedOut: true }), timeoutMs);
    child.stdout.on("data", chunk => { out = (out + chunk).slice(-4000); });
    child.stderr.on("data", chunk => { err = (err + chunk).slice(-4000); });
    child.on("error", error => !stopping && finish({ exitCode: null, detail: error.message.slice(0, 500) }));
    // Once stopping, the end of sh says nothing: the run is reported as stopped, once the whole group is.
    child.on("close", code => { if (!stopping) finish({ exitCode: code, detail: code === 0 ? lastLine(out) ?? lastLine(err) : lastLine(err) ?? lastLine(out) }); });
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}

/**
 * asked: the gate was asked (or is about to be) and the command has not been started; sending: the command was started and has not been seen to
 * end (this process stopped, or another run of the same operation is sending); sent / failed: it ended with exit code 0 / another; uncertain:
 * it was stopped at its deadline and may have sent.
 */
export type GroupSendState = "asked" | "sending" | "sent" | "failed" | "uncertain";
export type GroupGateMode = "observe" | "enforce";
export interface GroupSendRecord {
  outboundId: string; projectId: string; groupId: string; conversationId: string | null; kind: "message" | "daily_todo";
  /** The words, kept so that a send made while the gate was away can be recorded once it answers again. */
  text: string; textHash: string; state: GroupSendState; detail: string | null;
  /** judged: the gate judged this message; unavailable: the gate could not be reached and the message was sent without it (fail-open). */
  gate: "judged" | "unavailable"; gateError?: string;
  /** --for-notice: the group notice this message relays, kept so that recording it later (a send while the gate was away) still names it. */
  noticeId?: string;
  /** Whether the coordinator has the send result (for a send without the gate: whether it was recorded there afterwards). */
  resultRecorded: boolean;
  /** The coordinator refused the result for good (a 4xx such as FORBIDDEN or NOT_FOUND): never offered again, pruned like a recorded one. */
  gaveUp?: string;
  startedAt: string; endedAt: string | null;
}
export type GroupSendChange = Partial<Pick<GroupSendRecord, "state" | "detail" | "resultRecorded" | "endedAt" | "conversationId" | "gate" | "gateError" | "startedAt" | "gaveUp">>;
/** What the gate last said about a group on this machine: where its messages go and whether the project enforces. */
export interface GroupSendTarget { conversationId: string; mode: GroupGateMode | null; at: string }
export class GroupSendJournalError extends Error { readonly code = "JOURNAL_UNREADABLE"; }
export interface GroupSendJournal {
  get(outboundId: string): Promise<GroupSendRecord | null>;
  /** Write the record (state asked) unless the operation already has one; returns the record the journal holds. */
  ask(record: GroupSendRecord): Promise<GroupSendRecord>;
  /** Claim the right to run the command, once per operation: false when it was claimed before (by this or another run). */
  start(outboundId: string): Promise<boolean>;
  update(outboundId: string, change: GroupSendChange): Promise<GroupSendRecord>;
  target(groupId: string): Promise<GroupSendTarget | null>;
  rememberTarget(groupId: string, target: GroupSendTarget): Promise<void>;
  /**
   * One group's sends made while the gate was away whose result the coordinator does not have yet and did not refuse, oldest first. Several
   * group assistants may share this journal (one HOME): each records only its own group's sends.
   */
  unrecorded(projectId: string, groupId: string, limit: number): Promise<GroupSendRecord[]>;
  /** This group's sends relaying one notice that may have reached it (sent, sending, or with no end seen), whether recorded or not. */
  relayedNotice(projectId: string, groupId: string, noticeId: string): Promise<GroupSendRecord[]>;
  /**
   * Remove what no run needs any more: operations started before `before` whose result the coordinator has, and operations only asked about.
   * A send that is uncertain, or not recorded, stays until it is.
   */
  prune(before: string): Promise<number>;
}
export const groupSendTextHash = (text: string): string => createHash("sha256").update(text).digest("hex");
/**
 * An operation key that is not a UUID becomes one, the same for the same project, group and key: two groups may use the same key (todo-1222)
 * for their own messages. A UUID is used as it is and must be unique in the project.
 */
export function groupSendOperationId(projectId: string, groupId: string, key: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) return key.toLowerCase();
  const h = createHash("sha256").update(`evoloop-group-send\0${projectId}\0${groupId.toLowerCase()}\0${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${(8 | parseInt(h[16]!, 16) & 3).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const fileId = (value: string): string => { if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error("Invalid group send journal id"); return value.toLowerCase(); };
const finished = (record: GroupSendRecord): boolean => (record.state === "sent" || record.state === "failed") && (record.resultRecorded || record.gaveUp !== undefined);
/**
 * One file per operation under `<state dir>/group-send` (0600, the directory 0700), plus `<id>.started` once its command was claimed; the state
 * dir is EVOLOOP_STATE_DIR or ~/.local/state/evoloop/operations.
 */
export class FileGroupSendJournal implements GroupSendJournal {
  readonly directory: string;
  constructor(stateDirectory?: string) { this.directory = join(resolve(stateDirectory || join(homedir(), ".local", "state", "evoloop", "operations")), "group-send"); }
  private file(outboundId: string): string { return join(this.directory, `${fileId(outboundId)}.json`); }
  private startedFile(outboundId: string): string { return join(this.directory, `${fileId(outboundId)}.started`); }
  private targetFile(groupId: string): string { return join(this.directory, "targets", `${fileId(groupId)}.json`); }
  private async read<T>(file: string): Promise<T | null> {
    let raw: string;
    try { raw = await readFile(file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    try { return JSON.parse(raw) as T; }
    catch { throw new GroupSendJournalError(`发送日志 ${file} 读不出来（内容损坏）。核对群里这条是否已发出，再删掉这个文件，或者换一个新的 --operation。`); }
  }
  private async replace(file: string, value: unknown): Promise<void> {
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 }); await rename(temporary, file); }
    finally { await rm(temporary, { force: true }); }
  }
  private async exclusive(file: string, content: string): Promise<boolean> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    let handle;
    try { handle = await open(file, "wx", 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return false; throw error; }
    try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
    return true;
  }
  get(outboundId: string): Promise<GroupSendRecord | null> { return this.read<GroupSendRecord>(this.file(outboundId)); }
  async ask(record: GroupSendRecord): Promise<GroupSendRecord> {
    if (await this.exclusive(this.file(record.outboundId), JSON.stringify(record, null, 2) + "\n")) return record;
    return (await this.get(record.outboundId))!;
  }
  start(outboundId: string): Promise<boolean> { return this.exclusive(this.startedFile(outboundId), `${process.pid}\n`); }
  async update(outboundId: string, change: GroupSendChange): Promise<GroupSendRecord> {
    const saved = await this.get(outboundId);
    if (!saved) throw new Error(`No group send journal entry for ${outboundId}`);
    const next = { ...saved, ...change };
    await this.replace(this.file(outboundId), next);
    return next;
  }
  async target(groupId: string): Promise<GroupSendTarget | null> {
    const saved = await this.read<Partial<GroupSendTarget>>(this.targetFile(groupId));
    return saved?.conversationId ? { conversationId: saved.conversationId, mode: saved.mode ?? null, at: saved.at ?? "1970-01-01T00:00:00.000Z" } : null;
  }
  async rememberTarget(groupId: string, target: GroupSendTarget): Promise<void> {
    await mkdir(join(this.directory, "targets"), { recursive: true, mode: 0o700 });
    await this.replace(this.targetFile(groupId), { groupId, ...target });
  }
  private async records(): Promise<GroupSendRecord[]> {
    let names: string[];
    try { names = await readdir(this.directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const out: GroupSendRecord[] = [];
    for (const name of names.filter(n => /^[0-9a-f-]{36}\.json$/.test(n)))
      try { const record = await this.read<GroupSendRecord>(join(this.directory, name)); if (record) out.push(record); } catch { /* a damaged file is reported when its operation runs */ }
    return out;
  }
  async unrecorded(projectId: string, groupId: string, limit: number): Promise<GroupSendRecord[]> {
    return (await this.records()).filter(r => r.projectId === projectId && r.groupId === groupId && r.gate === "unavailable" && !r.resultRecorded && r.gaveUp === undefined
      && (r.state === "sent" || r.state === "failed" || r.state === "uncertain"))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt)).slice(0, limit);
  }
  async relayedNotice(projectId: string, groupId: string, noticeId: string): Promise<GroupSendRecord[]> {
    return (await this.records()).filter(r => r.projectId === projectId && r.groupId === groupId && r.noticeId === noticeId
      && (r.state === "sent" || r.state === "sending" || r.state === "uncertain"));
  }
  async prune(before: string): Promise<number> {
    let removed = 0;
    for (const record of await this.records()) {
      if (record.startedAt >= before || !(finished(record) || record.state === "asked")) continue;
      await rm(this.startedFile(record.outboundId), { force: true });
      await rm(this.file(record.outboundId), { force: true });
      removed++;
    }
    return removed;
  }
}

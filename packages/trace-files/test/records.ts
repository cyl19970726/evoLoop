// Made-up Claude desktop records. Every name, number, path and secret here is invented.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { Traces, readTraceConfig, type Limits } from "../src/index.ts";

export type Row = Record<string, unknown>;
export const id = (n: number, block = "a"): string => `${block.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const START = "/work/alpha";

/** Writes one session's lines the way the desktop does: times a minute apart, a number for each line. */
export class Session {
  readonly rows: Row[] = [];
  private minute = 0;
  constructor(readonly session: string, readonly day = "2026-12-20", readonly cwd = START, readonly letter = "b") {}
  private push(row: Row): this {
    const at = `${this.day}T${String(Math.floor(this.minute / 60)).padStart(2, "0")}:${String(this.minute % 60).padStart(2, "0")}:00.000Z`; this.minute++;
    this.rows.push({ parentUuid: null, isSidechain: false, cwd: this.cwd, gitBranch: "HEAD", sessionId: this.session, uuid: id(this.rows.length + 1, this.letter), timestamp: at, ...row }); return this;
  }
  bare(row: Row): this { this.rows.push(row); return this; }
  user(content: unknown, more: Row = {}): this { return this.push({ type: "user", message: { role: "user", content }, ...more }); }
  owner(words: string, more: Row = {}): this { return this.user(words, { origin: { kind: "human" }, ...more }); }
  peer(words: string, name = "甲会话"): this { return this.user(words, { isMeta: true, origin: { kind: "peer", name, from: "local_peer" } }); }
  notice(words: string): this { return this.user(words, { origin: { kind: "task-notification" } }); }
  queued(words: string, kind = "human"): this { const at = `${this.day}T00:${String(this.minute).padStart(2, "0")}:30.000Z`; return this.push({ type: "attachment", attachment: { type: "queued_command", prompt: words, commandMode: "prompt", origin: { kind }, timestamp: at } }); }
  says(words: string): this { return this.push({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: words }] } }); }
  /** The last words of a turn that came to its end. */
  ends(words: string): this { return this.push({ type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: words }] } }); }
  /** Sends a job off, and what the host says when that job is done. */
  sends(job: string): this { return this.push({ type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: job, name: "Agent", input: { prompt: "去看" } }] } }); }
  back(job: string): this { return this.notice(`<task-notification>\n<tool-use-id>${job}</tool-use-id>\n<status>completed</status>\n</task-notification>`); }
  runs(command: string, more: Row = {}): this { return this.tool("Bash", { command }, more); }
  tool(name: string, input: unknown, more: Row = {}): this { return this.push({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name, input }] }, ...more }); }
  gives(content: unknown, error = false): this { return this.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content, ...(error ? { is_error: true } : {}) }] } }); }
  link(number: number, repository = "acme/widget"): this { return this.bare({ type: "pr-link", sessionId: this.session, prNumber: number, prUrl: `https://github.com/${repository}/pull/${number}`, prRepository: repository, timestamp: `${this.day}T00:00:00.000Z` }); }
  title(name: string): this { return this.bare({ type: "custom-title", customTitle: name, sessionId: this.session }); }
  text(): string { return this.rows.map(row => `${JSON.stringify(row)}\n`).join(""); }
}

export interface Place { root: string; records: string; state: string; put(file: string, body: string): Promise<string>; more(file: string, body: string): Promise<void>; open(options?: { startedIn?: string[]; only?: string[]; limits?: Partial<Limits>; now?: () => Date }): Traces }
export async function place(t: TestContext): Promise<Place> {
  const root = await mkdtemp(join(tmpdir(), "evoloop-traces-")), records = join(root, "records"), state = join(root, "state");
  await mkdir(records); t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root, records, state,
    async put(file, body) { const path = join(records, file); await mkdir(dirname(path), { recursive: true }); await writeFile(path, body); return path; },
    more: (file, body) => appendFile(join(records, file), body),
    open({ startedIn = [START], only, limits, now } = {}) {
      const config = readTraceConfig({ traces: { enabled: true, stateDir: state, timeZone: "UTC", scopes: [{ projectId: "alpha", readers: [], folders: [{ path: records, startedIn, ...(only ? { only } : {}) }] }] } });
      return new Traces(config, config.scopes[0]!, limits, now);
    },
  };
}

const LETTERS = { base62: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", base64: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", base64url: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_", base36: "abcdefghijklmnopqrstuvwxyz0123456789", base32: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", hex: "0123456789abcdef", lower: "abcdefghijklmnopqrstuvwxyz", letters: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" };
export type Alphabet = keyof typeof LETTERS;
export const alphabets = Object.keys(LETTERS) as Alphabet[];
/** Always the same strings: about one in some millions of really random ones looks like words and is not covered, and a test that fails once in a while says nothing. */
let drawn = 0;
export function random(alphabet: Alphabet, length: number): string {
  const letters = LETTERS[alphabet], limit = 256 - 256 % letters.length; let out = "";
  while (out.length < length) for (const byte of createHash("sha256").update(`made up ${drawn++}`).digest()) if (byte < limit && out.length < length) out += letters[byte % letters.length];
  return out;
}

/** Whether any eight characters in a row of the secret can still be found. */
export function leaked(secret: string, text: string): boolean { for (let i = 0; i + 8 <= secret.length; i++) if (text.includes(secret.slice(i, i + 8))) return true; return false; }

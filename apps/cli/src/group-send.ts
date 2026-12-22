// Runs the machine's private group send command for `evoloop group send`, after the send gate let the message through. The command comes from
// EVOLOOP_GROUP_SEND_COMMAND; the conversation is passed as $1 (and EVOLOOP_GROUP_CONVERSATION_ID), never pasted into the command text, and the
// message goes to its standard input.
import { spawn } from "node:child_process";

const TIMEOUT_MS = 120_000;
const lastLine = (text: string): string | null => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1)?.slice(0, 500) ?? null;

export function runGroupSendCommand(command: string, target: { conversationId: string; groupId: string }, text: string, timeoutMs = TIMEOUT_MS): Promise<{ exitCode: number | null; detail: string | null }> {
  return new Promise(resolve => {
    const child = spawn("/bin/sh", ["-c", command, "evoloop-group-send", target.conversationId], {
      stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, EVOLOOP_GROUP_CONVERSATION_ID: target.conversationId, EVOLOOP_GROUP_ID: target.groupId },
    });
    let out = "", err = "", settled = false;
    const finish = (exitCode: number | null, detail: string | null) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ exitCode, detail }); };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(null, `发送命令 ${timeoutMs / 1000} 秒没有结束，已停止；群里是否已发出要人工核对`); }, timeoutMs);
    child.stdout.on("data", chunk => { out = (out + chunk).slice(-4000); });
    child.stderr.on("data", chunk => { err = (err + chunk).slice(-4000); });
    child.on("error", error => finish(null, error.message.slice(0, 500)));
    child.on("close", code => finish(code, code === 0 ? lastLine(out) ?? lastLine(err) : lastLine(err) ?? lastLine(out)));
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}

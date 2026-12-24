/**
 * Which processes are the stand's: each is written down in <stand>/pids when it starts, with the moment it started. A process id alone proves
 * nothing, because it is used again; the two together do. (This machine's `ps` does not show another process's environment, so a mark there
 * would not be seen.)
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** `ps` writes the start the same way every time only with the same language and time zone. */
export const plain = () => ({ ...process.env, LC_ALL: "C", TZ: "UTC" });

/** When the process with this id started, or null when there is none. */
export function startedAt(pid) {
  try { return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { env: plain(), stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null; }
  catch { return null; }
}

/** Whether the process with this id is still the one that was written down. */
export const same = (pid, started) => !!started && startedAt(pid) === started;

export function note(root, pid, what, started = startedAt(pid)) {
  // One that has already ended needs no writing down.
  if (started) appendFileSync(join(root, "pids"), `${JSON.stringify({ pid, started, what })}\n`);
}

/** @returns {{ pid: number; started: string; what: string }[]} */
export function noted(root) {
  const file = join(root, "pids");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
}

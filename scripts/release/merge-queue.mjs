import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("./merge-queue.py", import.meta.url));

export function mergeStateDirectory(config) {
  const directory = config.automation?.stateDir ??
    join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "evoloop", "merge-gate");
  if (!isAbsolute(directory)) throw Error("发布状态目录须为绝对路径");
  return directory;
}

export function readMergeQueue(stateDir) {
  const {active, waiting} = JSON.parse(execFileSync("python3", [helper, "status", join(stateDir, "queue")], {encoding:"utf8"}));
  return {active, waiting};
}

export function formatMergeQueue({active, waiting}) {
  const elapsed = (label, seconds) => seconds === null ? `${label}时长未知` : `${label} ${seconds} 秒`;
  const format = row => [row.operator, row.pr === null ? row.entry : `PR #${row.pr}`,
    `进程 ${row.pid}`, elapsed("排队", row.waitSeconds)].join(" · ");
  return [active ? `处理中：${format(active)} · ${elapsed("已处理", active.activeSeconds)}` : "处理中：无",
    ...waiting.map(row => "等待中：" + format(row))].join("\n");
}

export async function withMergeQueue({stateDir, lockDirectory, entry, pr = null, log = console.log}, work) {
  const locker = spawn("python3", [helper, "run", join(stateDir, "queue"), lockDirectory, entry, pr === null ? "" : String(pr)],
    {stdio:["pipe", "pipe", "inherit"]});
  const closed = once(locker, "close");
  // If the helper exits first, the handshake below diagnoses it without an unhandled pipe error.
  locker.stdin.on("error", () => {});
  const lines = createInterface({input:locker.stdout});
  try {
    const acquired = await Promise.race([(async () => {
      for await (const line of lines) {
        const event = JSON.parse(line);
        if (event.status !== "queued") return event;
        log(`PR #${pr} 已排队，等待发布主机合并锁…`);
      }
    })(), closed.then(() => null)]);
    if (acquired?.status === "busy") return {busy:true};
    if (acquired?.status !== "active") throw Error("无法取得发布主机合并锁");
    if (entry === "manual") log(`PR #${pr} 轮到执行 · 排队 ${acquired.waitSeconds} 秒`);
    return await work();
  } finally {
    lines.close();
    locker.stdin.end();
    await closed;
  }
}

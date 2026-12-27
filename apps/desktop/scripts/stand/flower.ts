/**
 * A made-up flower shop, laid out in a `--claude` stand by a command of its own, after `up`:
 *   node --import tsx apps/desktop/scripts/stand/flower.ts <the stand's directory> [--helper <seat>]
 * The stand's repository becomes the shop's, with a small tool that says when an order arrives and is wrong for one day of the week. The shop's
 * "group" is two text files: a line added to 来信.txt is said to the helper seat as any message is, and what the seats `say` goes to 发出.txt.
 * Nothing talks to any chat service. All names and orders are made up.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { note } from "./pids.mjs";
import type { Repository } from "./repo.ts";

export const shop: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "flower-shop-demo", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`,
  ".gitignore": "node_modules/\n",
  "shop/arrive.mjs": `/** 下单那天是周几，送到是周几：下单后第二天备花，第三天送到。用法：node shop/arrive.mjs 周五 */
import { pathToFileURL } from "node:url";

const days = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function arrive(ordered) {
  const from = days.indexOf(String(ordered).replace("星期", "周").replace("周天", "周日"));
  if (from < 0) throw new Error(\`认不出“\${ordered}”，写成 周一 到 周日\`);
  return days[(from + 2) % 7];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(arrive(process.argv[2]));
`,
  // The day the tool gets wrong is not tried here, or the fault would show at once.
  "shop/arrive.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { arrive } from "./arrive.mjs";

test("下单后第三天送到", () => {
  assert.equal(arrive("周一"), "周三");
  assert.equal(arrive("周二"), "周四");
  assert.equal(arrive("周三"), "周五");
});
`,
};
const ways = (root: string) => `
## 花店

- 查送达日：\`node ${join(root, "online", "shop/arrive.mjs")} 周五\`（线上的那一份）。
- 群里客人的话会递给群助手。回客人用 \`say "……"\`，客人看到的就是这一句。
`;

/** The shop's files in the repository, every seat's checkout on them, the copy online, and the two files of the group with `say` to write one. */
export function lay(root: string, { path, online }: Repository, seats: { cwd: string; edits: boolean }[]): void {
  const at = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  at(path, "fetch", "-q", "origin"); at(path, "switch", "-q", "main"); at(path, "reset", "-q", "--hard", "origin/main");
  const kept = existsSync(join(path, "AGENTS.md")) ? readFileSync(join(path, "AGENTS.md"), "utf8") : "";
  at(path, "rm", "-rqf", ".");
  for (const [name, content] of Object.entries({ ...shop, "AGENTS.md": kept + ways(root) })) { mkdirSync(dirname(join(path, name)), { recursive: true }); writeFileSync(join(path, name), content); }
  at(path, "add", "-A"); at(path, "commit", "-qm", "花店"); at(path, "push", "-q", "origin", "main");
  for (const { cwd, edits } of seats) at(cwd, ...edits ? ["switch", "-q", "-C", "shop", "origin/main"] : ["checkout", "-q", "--detach", "origin/main"]);
  at(online, "fetch", "-q", "origin"); at(online, "reset", "-q", "--hard", "origin/main");
  mkdirSync(join(root, "group"), { recursive: true });
  for (const name of ["来信.txt", "发出.txt"]) writeFileSync(join(root, "group", name), "");
  writeFileSync(join(root, "bin", "say"), `#!/bin/sh\n[ -n "$*" ] || { echo '用法：say "要对客人说的话"' >&2; exit 2; }\nprintf '%s %s\\n' "$(date +%H:%M)" "$*" >> '${join(root, "group", "发出.txt")}'\necho 发出去了\n`, { mode: 0o755 });
}

interface Stand { origin: string; projects: string[]; own?: Repository; seats?: { name: string; cwd: string; edits: boolean }[] }

function main(where: string | undefined, options: string[]): void {
  if (!where || !existsSync(join(where, "stand.json"))) throw new Error("flower.ts <the directory of a stand made with `stand.ts up … --claude`> [--helper <seat>]");
  const root = realpathSync(where), at = (name: string) => join(root, name), read = <T,>(name: string) => JSON.parse(readFileSync(at(name), "utf8")) as T;
  const stand = read<Stand>("stand.json"), given = options.indexOf("--helper"), helper = given < 0 ? "群助手" : options[given + 1]!;
  if (!stand.seats || !stand.own) throw new Error("the shop is for a stand with Claude seats: stand.ts up … --claude <config directory> --seats 组长,群助手,复盘,试的人 --edit 复盘");
  if (!stand.seats.some(seat => seat.name === helper)) throw new Error(`no seat "${helper}": the stand has ${stand.seats.map(seat => seat.name).join("，")}`);
  if (existsSync(at("group"))) throw new Error("the shop is laid out already");
  lay(root, stand.own, stand.seats);
  // The line that comes in is said by the stand's notices, which the service lets speak to the first seat only until told otherwise. It reads this on every message.
  interface Grant { projectId: string; sessionId: string; senderActorId: string; receiverActorId: string }
  const settings = read<{ sessionMessages: { grants: Grant[] } }>("integrations.json"), { grants } = settings.sessionMessages;
  const owners = grants.find(grant => grant.projectId === stand.projects[0] && grant.receiverActorId === helper)!;
  if (!grants.some(grant => grant.sessionId === owners.sessionId && grant.senderActorId === "系统通知")) grants.push({ ...owners, senderActorId: "系统通知" });
  writeFileSync(at("integrations.json"), JSON.stringify(settings, null, 2));
  rmSync(at("group/watch.log"), { force: true });
  const out = openSync(at("group/watch.log"), "a");
  const child = spawn(process.execPath, [fileURLToPath(new URL("flower-watch.mjs", import.meta.url)), root, helper], { cwd: at("group"), detached: true, stdio: ["ignore", out, out], env: { PATH: process.env.PATH } });
  child.unref();
  note(root, child.pid!, "花店的来信");
  console.log(`花店摆好了。来信：echo '客人甲：……' >> ${at("group/来信.txt")}\n发出的话：${at("group/发出.txt")}\n来信递给 ${helper}；线上那一份的工具：${join(stand.own.online, "shop/arrive.mjs")}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2], process.argv.slice(3));

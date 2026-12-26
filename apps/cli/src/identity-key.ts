import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { open, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";
import { parseAuthConfig, tokenFingerprintPrefix } from "@evoloop/contracts";

export class IdentityFileError extends Error {
  constructor(message: string, readonly code = "INVALID_IDENTITY_FILE") { super(message); }
}

/** Who sits at the terminal: what they are told, what they type, and their clipboard, the only place a new key is put. */
export interface Person {
  tell(text: string): void;
  ask(text: string): Promise<string>;
  copy(text: string): Promise<void>;
  clipboard(): Promise<string>;
}

const through = (program: string, input = "") => new Promise<string>((resolve, reject) => {
  const child = spawn(program, [], { stdio: ["pipe", "pipe", "ignore"] });
  let said = "";
  child.stdout.setEncoding("utf8").on("data", text => { said += text; });
  child.once("error", reject).once("close", code => code === 0 ? resolve(said) : reject(new Error(`${program} ended with ${code}`)));
  child.stdin.end(input);
});

/** A key is for a person to make. What runs without a terminal is refused: that stops who does it in passing, not a program that opens a terminal of its own. */
export function personAtTerminal(): Person {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new IdentityFileError("换钥匙要你自己在终端里跑这条命令，不能由程序代跑。什么都没改。", "PERSON_REQUIRED");
  if (process.platform !== "darwin") throw new IdentityFileError("新钥匙只放剪贴板，这条命令现在只会用 Mac 的剪贴板。什么都没改。", "CLIPBOARD_UNAVAILABLE");
  // However this ends, also with its window closed and nothing left to write to, the key does not stay in the clipboard.
  let held = "";
  process.once("exit", () => { if (held && spawnSync("/usr/bin/pbpaste", { encoding: "utf8" }).stdout === held) spawnSync("/usr/bin/pbcopy", { input: "" }); });
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));
  return {
    tell: text => { process.stderr.write(text); },
    ask: async text => {
      const line = createInterface({ input: process.stdin, output: process.stderr }), gone = new AbortController();
      line.once("close", () => gone.abort());
      try { return (await line.question(text, { signal: gone.signal })).trim(); } finally { line.close(); }
    },
    copy: async text => { held ||= text; await through("/usr/bin/pbcopy", text); held = text; },
    clipboard: () => through("/usr/bin/pbpaste"),
  };
}

type Entry = Record<string, unknown> & { actorId: string };
const unkeyed = ({ token: _token, tokenFingerprint: _print, ...rest }: Entry) => rest;

async function entriesOf(file: string, actor: string) {
  const seen = await readFile(file, "utf8");
  let entries: Entry[];
  try { entries = JSON.parse(seen); } catch { throw new IdentityFileError("身份文件不是正确的 JSON。什么都没改。"); }
  try { parseAuthConfig(entries); } catch (error) { throw new IdentityFileError(error instanceof Error ? error.message : "Invalid identity file."); }
  const mine = entries.filter(entry => entry.actorId === actor);
  if (!mine.length) throw new IdentityFileError(`身份文件里没有“${actor}”。什么都没改。`, "IDENTITY_NOT_FOUND");
  // One name may hold keys that open different things. Which of them is meant cannot be told from the name, and dropping the wrong one shuts somebody out.
  if (mine.some(entry => !isDeepStrictEqual(unkeyed(entry), unkeyed(mine[0]!))))
    throw new IdentityFileError(`“${actor}”有几条，项目或者权限不一样，分不清要换哪一条。请手工改。什么都没改。`, "IDENTITY_AMBIGUOUS");
  return { seen, entries, mine };
}

/** The whole new file is on disk before it takes the old one's place, so whatever stops this leaves one of the two. No copy of the old one stays: the old key is in it. */
async function replace(file: string, seen: string, entries: Entry[]) {
  parseAuthConfig(entries);
  const target = await realpath(file), temporary = `${target}.${randomUUID()}.tmp`;
  try {
    // One that was killed between the two has left everybody's keys behind.
    for (const name of await readdir(dirname(target)))
      if (name.startsWith(`${basename(target)}.`) && /^[0-9a-f-]{36}\.tmp$/.test(name.slice(basename(target).length + 1))) await rm(join(dirname(target), name), { force: true });
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(entries, null, 2)}\n`); await handle.sync(); } finally { await handle.close(); }
    if (await readFile(target, "utf8") !== seen) throw new IdentityFileError("你确认的这会儿，身份文件被别处改过。什么都没改，重新跑一次。", "IDENTITY_FILE_CHANGED");
    await rename(temporary, target);
  } finally { await rm(temporary, { force: true }); }
}

async function confirmed(person: Person, question: string, word: string) {
  const answer = await person.ask(question).catch(() => "");
  if (answer !== word) throw new IdentityFileError("没有确认，什么都没改。", "NOT_CONFIRMED");
}

/** Adds an entry like the one this identity has, with the fingerprint of a new key alone. The old key stays good until `finishKey`. */
export async function newKey(file: string, actor: string, person: Person) {
  const { seen, entries, mine } = await entriesOf(file, actor), last = mine.at(-1)!;
  // Most likely of a run before this one that was never finished, and that key may be lost: it was only in the clipboard.
  const unfinished = mine.length > 1 && last.tokenFingerprint !== undefined ? last : null;
  const heed = ["正在跑的这一版，和它的上一版，都要认得只写指纹的身份。正在跑的不认得，一写进去就开始出错；上一版不认得，切回去服务起不来。",
    "客户端里开着的“要你决定”，先用旧钥匙都答完。换上新钥匙以后，以前问的那些你看不到，也答不了。",
    "有脚本要读这个文件里的钥匙原文的，先改好。",
    "用这台 Mac 自带的“终端”跑，别用 evoLoop 客户端里的终端：等会儿要重启服务，那种终端会跟着关掉。"];
  if (mine.length > 1) heed.push(`这个名字现在有 ${mine.length} 把钥匙，别的电脑、脚本在用的也算在里面。最后收尾时只留这次新造的，别的都去掉。`);
  if (unfinished) heed.push("最后那把只写着指纹，多半是上次造的、还没收尾，这一次会顶掉它。它要是正在用，先别往下走。");
  if (!(last.permissions as unknown[] | undefined)?.length) heed.push("这个身份只能看。它要是给浏览器读页面用的（readerActorId），别换：一写进去，浏览器就读不了页面。");
  person.tell(`给“${actor}”换一把新钥匙。换以前，先看这几件事：\n${heed.map((text, at) => `${at + 1}. ${text}\n`).join("")}`);
  await confirmed(person, "都看过、都做好了，就打“做好了”再按回车：", "做好了");
  const key = randomBytes(32).toString("base64url"), made = { tokenFingerprint: createHash("sha256").update(tokenFingerprintPrefix).update(key).digest("hex"), ...unkeyed(last) } as unknown as Entry;
  try {
    await person.copy(key);
    await replace(file, seen, entries.flatMap(entry => entry !== last ? [entry] : unfinished ? [made] : [entry, made]));
    person.tell(`
新钥匙在剪贴板里，别处都没有。文件里只多了它的指纹，旧钥匙先留着。
接着：重启服务。重启好了，先看一眼有没有刚来的“要你决定”，有就答掉。
再在客户端里点左上角的项目名，选“连接另一个服务”，地址照旧填，新钥匙贴进“访问令牌”。不用先退出登录。
登进去以后，再跑一次这条命令，后面加上 --finish，去掉旧的。
这台电脑要是会记剪贴板历史，把那一条也删掉。
`);
    await person.ask("贴好了再按回车，剪贴板就清掉。这时候别关这个窗口：").catch(() => "");
  } finally {
    // Something else may have been copied since; that is not ours to clear.
    if (await person.clipboard().catch(() => key) === key) await person.copy("").catch(() => person.tell("剪贴板没清掉，请你自己复制点别的盖掉它。\n"));
  }
  return { status: "prepared" as const, actor, next: "restart the service, log in with the new key, then run this again with --finish" };
}

/** Drops every entry of this identity but the newest. */
export async function finishKey(file: string, actor: string, person: Person) {
  const { seen, entries, mine } = await entriesOf(file, actor), last = mine.at(-1)!;
  if (mine.length === 1) throw new IdentityFileError(`“${actor}”只有一条，没有旧的要去掉。什么都没改。`, "NOTHING_TO_FINISH");
  if (last.tokenFingerprint === undefined) throw new IdentityFileError(`“${actor}”最后那条不是新造的钥匙，去掉别的可能会把你关在外面。先不加 --finish 跑一次。什么都没改。`, "NOTHING_TO_FINISH");
  person.tell(`“${actor}”只留最后造的那把钥匙，别的 ${mine.length - 1} 把都去掉。别的电脑、脚本在用的也算在里面，去掉就进不来了。
还没用新的那把登进去过的话，先别往下走。\n`);
  await confirmed(person, "已经用新钥匙登进去了，就打“登进去了”再按回车：", "登进去了");
  await replace(file, seen, entries.filter(entry => entry.actorId !== actor || entry === last));
  person.tell("旧钥匙去掉了。有的地方马上就不认它，再重启一次服务，就哪儿都不认了。\n");
  return { status: "finished" as const, actor, removed: mine.length - 1, next: "restart the service; until then the old key still works in places" };
}

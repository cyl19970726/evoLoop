import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import type { SceneChanges, SceneUndone } from "@evoloop/contracts/scene";
import { Shadow } from "../src/scene/shadow.js";
import { world } from "./scene-world.js";

/** Every file with its content, ignored ones and those of repositories inside as well. */
function everything(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of readdirSync(root, { withFileTypes: true, recursive: true })) {
    const path = join(item.parentPath, item.name).slice(root.length + 1);
    if (item.isFile() && path !== ".git" && !/(^|\/)\.git\//.test(path)) out.set(path, readFileSync(join(root, path), "latin1"));
  }
  return out;
}
/** `SCENE_ROUNDS` and `SCENE_SEED` run more of them, or one of them again. */
const rounds = Number(process.env.SCENE_ROUNDS ?? 12), first = Number(process.env.SCENE_SEED ?? 1);

test("whatever a Turn does with whatever files, undoing it loses none that was there before", async t => {
  let undone = 0, stayed = 0, again = 0; const list = Shadow.prototype.list; t.after(() => { Shadow.prototype.list = list; });
  for (let round = first; round < first + rounds; round++) {
    // A fixed pseudo-random run: the same steps for the same number.
    let seed = round * 7919; const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const w = await world(t, { "a.txt": "a 1\na 2\na 3\n", "b.md": "b 1\nb 2\n", "src/c.js": "c 1\nc 2\nc 3\nc 4\n", "src/d.crlf": "d 1\r\nd 2\r\n", "n.ipynb": "code\nOUTPUT\n", "local.cfg": "default\n",
      ".gitignore": ".env\nbuilt/\n*.log\n", ".gitattributes": "*.crlf text\n*.ipynb filter=strip\n*.md merge=union\n" });
    w.git("config", "filter.strip.clean", "grep -v OUTPUT"); w.git("config", "filter.strip.smudge", "cat");
    w.put(".env", "SECRET=1\n"); w.put("built/out.js", "built\n"); w.put("built/deep/x.txt", "deep\n"); w.put("run.log", "log\n"); w.put("mine.txt", "mine, not committed\n"); w.put("b.md", "b 1\nmine\nb 2\n"); w.put("n.ipynb", "code\nOUTPUT mine\n"); w.put("private.txt", "private\n"); chmodSync(join(w.wt, "private.txt"), 0o600);
    w.git("init", "-q", "inner"); w.put("inner/i.txt", "inner\n"); w.put("inner/deep/j.txt", "inner deep\n");
    w.git("update-index", "--skip-worktree", "local.cfg"); w.put("local.cfg", "the owner's own\n");
    // Now and then the names cannot all be listed.
    Shadow.prototype.list = round % 6 ? list : async () => ({ list: null });
    let n = 0; const files = () => [...everything(w.wt).keys()], any = () => { const all = files(); return all[pick(all.length)]; }, at = (path: string) => join(w.wt, path);
    const place = () => ["new", "src/new", "built/new", "other/new", "中文/新"][pick(5)]! + `-${++n}` + [".txt", ".log", ".crlf", ".ipynb", ".md"][pick(5)]!, room = (path: string) => {
      try { mkdirSync(dirname(at(path)), { recursive: true }); return at(path); }
      catch { return at(path.replaceAll("/", "-")); } // Below a link to nowhere.
    };
    const set = (path: string, text: string) => { rmSync(at(path), { recursive: true, force: true }); writeFileSync(at(path), text); };
    const did: string[] = [], act = (who: string) => {
      // The owner goes on, half of the time, where the agent has written.
      const theirs = who === "owner" && pick(2) ? [...everything(w.wt)].filter(([, text]) => text.includes("agent ")).map(([path]) => path) : [];
      const path = theirs.length ? theirs[pick(theirs.length)] : any(); if (!path) return; const what = pick(17);
      did.push(`${who} ${["makes", "edits", "writes over", "removes", "renames", "copies and removes", "changes .gitignore", "changes .gitattributes", "changes the mode of", "moves over", "moves the directory of", "opens the repository inside", "puts a link to its new place where was the directory of", "puts a link to nowhere where was the directory of", "puts a file where was the directory of", "puts a directory in the place of", "writes at the top of"][what]} ${path}`);
      const others = files().filter(p => p !== path), other = others[pick(Math.max(1, others.length))];
      if (what === 0) writeFileSync(room(place()), `${who} ${n}\n`);
      else if (what === 1) writeFileSync(at(path), `${readFileSync(at(path), "utf8")}${who} ${++n}\n`);
      else if (what === 2) writeFileSync(at(path), `${who} ${++n}\n`);
      else if (what === 3) rmSync(at(path));
      else if (what === 4) renameSync(at(path), room(place()));
      else if (what === 5) { copyFileSync(at(path), room(place())); rmSync(at(path)); }
      else if (what === 6) set(".gitignore", ["", ".env\n", "*.txt\n", "built/\n*.log\n", "src/\n.env\n"][pick(5)]!);
      else if (what === 7) set(".gitattributes", ["", "* text=auto eol=crlf\n", "*.txt filter=strip\n", "* merge=union\n"][pick(4)]!);
      else if (what === 8) chmodSync(at(path), [0o600, 0o644, 0o755][pick(3)]!);
      else if (what === 9) { if (other) renameSync(at(path), at(other)); }
      else if (what === 10) { const dir = path.split("/")[0]!; if (dir !== path) { const to = `moved-${++n}`; if (pick(2)) renameSync(at(dir), at(to)); else { cpSync(at(dir), at(to), { recursive: true, preserveTimestamps: true }); rmSync(at(dir), { recursive: true }); } } }
      else if (what === 14) { const dir = path.split("/")[0]!; if (dir !== path) { rmSync(at(dir), { recursive: true }); writeFileSync(at(dir), `${who} ${++n}\n`); } }
      else if (what === 15) { rmSync(at(path)); mkdirSync(at(path)); writeFileSync(at(`${path}/in-${++n}.txt`), `${who} ${n}\n`); }
      else if (what === 16) writeFileSync(at(path), `${who} ${++n}\n${readFileSync(at(path), "utf8")}`);
      else if (what >= 12) { const dir = path.split("/")[0]!; if (dir !== path) { const to = `moved-${++n}`; if (what === 13) rmSync(at(dir), { recursive: true }); else if (pick(2)) renameSync(at(dir), at(to)); else { cpSync(at(dir), at(to), { recursive: true }); rmSync(at(dir), { recursive: true }); } symlinkSync(to, at(dir)); } }
      else rmSync(at("inner/.git"), { recursive: true, force: true });
    };
    const before = everything(w.wt);
    await w.turn(async () => { for (let i = 3 + pick(6); i > 0; i--) act("agent"); });
    const ended = everything(w.wt); for (let i = pick(4); i > 0; i--) act("owner");
    /** Only a name for a file that is somewhere else: when the link goes, the file stays where it is. */
    const links = readdirSync(w.wt, { withFileTypes: true }).filter(item => item.isSymbolicLink()).map(item => `${item.name}/`), named = (path: string) => links.some(link => path.startsWith(link));
    const then = everything(w.wt), now = (await w.get<SceneChanges>("changes")).body, says = () => `round ${round}:\n${did.join("\n")}`;
    assert.ok(now.undo, `${says()}\n${JSON.stringify(now)}`);
    if (!now.undo.available) continue;
    // In half of them some of the names are taken off the list first.
    const exclude = round % 2 ? now.undo.paths.filter(() => pick(4) === 0) : [];
    const turnId = now.undo.turnId, press = (tree: string | null) => w.post<SceneUndone>("undo", { operationId: randomUUID(), turnId, expectedTree: tree, exclude });
    let done = await press(now.tree);
    // Told to look again, one does, and then it has to be settled.
    if (done.body.code === "SCENE_CHANGED") { again++; done = await press((await w.get<SceneChanges>("changes")).body.tree); }
    const after = everything(w.wt);
    if (done.status !== 200) { assert.deepEqual([...after], [...then], `${says()}\nrefused, so nothing changed`); assert.equal(done.body.code, exclude.length ? "INVALID_COMMAND" : "UNDO_UNAVAILABLE", `${says()}\n${JSON.stringify(done.body)}`); continue; }
    undone += done.body.undone.length; stayed += done.body.kept.length;
    const written = (text = "") => new Set(text.match(/owner \d+/g)), all = (files: Map<string, string>) => written([...files.values()].join("\n"));
    // By name: as before the Turn or as before the undo, or both at once where the owner went on in the same file.
    for (const [path, text] of before) { const is = after.get(path); assert.ok(is === text || is === then.get(path) || is === undefined && named(path) || is !== undefined && then.get(path) !== ended.get(path), `${says()}\n${path} is neither: ${JSON.stringify(is)}`); }
    // By content: what was there before the Turn and had survived it, under whatever name, is still somewhere.
    const left = new Set(after.values());
    for (const [path, text] of before) if (text && [...then.values()].includes(text)) assert.ok(left.has(text), `${says()}\nwhat was in ${path} is nowhere any more; undone ${done.body.undone}`);
    // What the owner wrote after the Turn is there, whatever was taken out around it.
    const kept = all(after); for (const words of all(then)) assert.ok(kept.has(words), `${says()}\n"${words}" is nowhere any more; undone ${done.body.undone}`);
    // And what is said to stay did.
    for (const { path } of done.body.kept) if (!named(path)) assert.equal(after.get(path), then.get(path), `${says()}\n${path} was to stay`);
    for (const path of done.body.excluded ?? []) if (!named(path)) assert.equal(after.get(path), then.get(path), `${says()}\n${path} was taken off the list`);
    for (const path of exclude) assert.ok(done.body.excluded?.includes(path), `${says()}\n${path} is not said to stay`);
    for (const { from, to } of now.undo.moved ?? []) assert.equal(done.body.undone.includes(from), done.body.undone.includes(to), `${says()}\nhalf of ${from} -> ${to}`);
    assert.ok(existsSync(w.wt)); assert.deepEqual(w.notes, [], says());
    // Taken back, everything is as it was before the undo. What the undo put back stays as one file more when it is ignored again; with nothing else
    // to do this is refused. What is in the place of another file keeps that one out.
    const back = await w.post(`undo/${done.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: (await w.get<SceneChanges>("changes")).body.tree });
    assert.ok(back.status === 200 || back.body.code === "UNDO_UNAVAILABLE", `${says()}\n${JSON.stringify(back.body)}`); const taken = everything(w.wt);
    for (const [path, text] of then) assert.ok(taken.get(path) === text || [...taken.keys()].some(other => other.startsWith(`${path}/`) || path.startsWith(`${other}/`)), `${says()}\n${path} was not taken back: ${JSON.stringify(taken.get(path))}`);
    for (const [path, text] of taken) assert.ok(then.has(path) || before.get(path) === text, `${says()}\n${path} is new after taking it back`);
  }
  t.diagnostic(`${rounds} Turns: ${undone} files taken back, ${stayed} left, ${again} times told to look again`); assert.ok(rounds < 5 || undone > 5);
});

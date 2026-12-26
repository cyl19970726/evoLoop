// How evoLoop takes in the canvas (apps/canvas), one way only: evoLoop knows the canvas, the canvas knows nothing of evoLoop. The skill evoloop-canvas says
// how it is used here, and what it packs is a Document that evoLoop accepts and that opens again as the canvas it was.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findChrome } from "../../apps/canvas/src/picture/chrome.mjs";
import { documentImportSchema } from "../../packages/contracts/dist/process-documents.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../.."), canvas = join(root, "apps/canvas"), run = promisify(execFile), chrome = findChrome();
const env = { ...process.env, ...chrome ? { CANVAS_CHROME: chrome } : {}, ...process.platform === "linux" ? { CANVAS_NO_SANDBOX: "1" } : {} };
const made = [];
after(async () => { for (const dir of made) await rm(dir, { recursive: true, force: true }); });
const fresh = async () => { const dir = await mkdtemp(join(tmpdir(), "evoloop-canvas-")); made.push(dir); return dir; };

test("the canvas stands on its own: it names no part of evoLoop, takes no package and reads no file outside its folder", async () => {
  const files = (await readdir(canvas, { recursive: true, withFileTypes: true })).filter(one => one.isFile() && !/node_modules|\.canvas/.test(one.parentPath) && /\.(mjs|js|css|html|json|md)$/.test(one.name)).map(one => join(one.parentPath, one.name));
  assert.ok(files.length > 30);
  for (const file of files) {
    const text = await readFile(file, "utf8"), name = file.slice(canvas.length + 1);
    // Where to fetch it from is the one thing the README has to say with that name in it.
    assert.doesNotMatch(name === "README.md" ? text.replace(/^(git clone .*|cd evoLoop\/apps\/canvas)$/gm, "") : text, /evoloop|SEAT_BROWSER|\.agents\/skills\/evo/i, name);
    if (!name.endsWith(".mjs")) continue;
    for (const [, from] of text.matchAll(/(?:^import .*?from |import\()"([^"]+)"/gm)) assert.ok(from.startsWith("node:") || from.startsWith(".") && resolve(dirname(file), from).startsWith(canvas + "/"), `${name} takes ${from}`);
  }
  const { dependencies, peerDependencies } = JSON.parse(await readFile(join(canvas, "package.json"), "utf8"));
  assert.deepEqual([dependencies, peerDependencies], [undefined, undefined]);
});

test("the skills are files, not links: a release compares files, and a link in their place would pass unseen", async () => {
  const links = (await readdir(join(root, ".agents/skills"), { recursive: true, withFileTypes: true })).filter(one => one.isSymbolicLink());
  assert.deepEqual(links.map(one => join(one.parentPath, one.name)), []);
});

test("there is one command, for people and agents alike: the skill and the guide name it, and the skill brings none of its own", async () => {
  const skill = join(root, ".agents/skills/evoloop-canvas");
  assert.deepEqual((await readdir(skill)).filter(name => name !== ".DS_Store").sort(), ["SKILL.md", "pack.mjs"]);
  for (const file of [join(skill, "SKILL.md"), join(root, "docs/development/agent-cli.md")]) assert.deepEqual([...(await readFile(file, "utf8")).matchAll(/^C=(\S+)/gm)].map(([, path]) => path), ["apps/canvas/bin/canvas.mjs"], file);
});

test("away from the canvas, packing says what is missing", async () => {
  const lone = await fresh(); await cp(join(root, ".agents/skills/evoloop-canvas"), join(lone, ".agents/skills/evoloop-canvas"), { recursive: true });
  await assert.rejects(run(process.execPath, [join(lone, ".agents/skills/evoloop-canvas/pack.mjs"), lone, "--project", "p", "--author", "a", "--out", join(lone, "out.json")]), error => error.code === 2 && /仓库要有 apps\/canvas/.test(error.stderr));
});

test("a canvas becomes a Document and opens again out of it", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000 }, async () => {
  const out = join(await fresh(), "import.json"), dir = join(canvas, "examples/refund"), pack = join(root, ".claude/skills/evoloop-canvas/pack.mjs");
  const project = "11111111-1111-4111-8111-111111111111", actor = "22222222-2222-4222-8222-222222222222";
  await run(process.execPath, [pack, dir, "--project", project, "--author", actor, "--out", out], { env });
  const { command, uploads } = documentImportSchema.parse(JSON.parse(await readFile(out, "utf8")));
  assert.equal(command.source.entrypoint, "target.html");
  assert.ok(command.source.assets.some(one => one.path === "target/canvas.json" && one.mediaType === "application/json"));
  assert.equal(uploads.length, command.source.assets.length + 1);
  // What `evoloop original` writes out.
  const back = await fresh();
  for (const { path, blobId } of command.source.assets) { await mkdir(dirname(join(back, path)), { recursive: true }); await writeFile(join(back, path), Buffer.from(uploads.find(one => one.blobId === blobId).base64, "base64")); }
  await run(process.execPath, [join(canvas, "bin/canvas.mjs"), "check", back], { env });
  await assert.rejects(run(process.execPath, [pack, dir, "--project", project, "--author", actor, "--document", project, "--out", `${out}.2`], { env }), /expected-version/);
});

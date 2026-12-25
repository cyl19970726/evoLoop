// How a backup copies attachments (scripts/backup.mjs, copyTree): on macOS as clones, which take no room of their own until one side is changed;
// anywhere else file by file. Either way what is in the copy is checked against the source, before and after.
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canClone, copied, copyTree, listFiles } from "./backup.mjs";

const mac = process.platform === "darwin" ? false : "cloning is only on macOS; run on a Mac, the result is in the pull request";
/** A Mac with source and copy on one APFS disk, whatever this machine is: for the tests that put something else in the place of `cp`. */
const APFS = { platform: "darwin", stat: async () => ({ dev: 1 }), statfs: async () => ({ type: 26 }) };
const ELSEWHERE = { ...APFS, platform: "linux" };

async function tree(t) {
  const root = await mkdtemp(join(tmpdir(), "copy-tree-")), source = join(root, "source");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(source, "objects", "ab"), { recursive: true });
  await writeFile(join(source, "first"), "first bytes"); await writeFile(join(source, "objects", "second"), "second bytes"); await writeFile(join(source, "objects", "ab", "third"), "");
  return { root, source, copy: join(root, "copy") };
}
/** In the place of /bin/cp, called as it is: cp -cR SOURCE/ COPY/ */
async function instead(root, body) {
  const path = join(root, `cp-${Math.random().toString(16).slice(2)}`);
  await writeFile(path, `#!/bin/sh\nset -e\n[ "$1" = "-cR" ] || exit 64\ncp -R "$2." "$3"\n${body}\n`, { mode: 0o700 });
  return path;
}
const REAL = [["file by file", { look: ELSEWHERE }, "copy"], ...(mac ? [] : [["as clones", {}, "clone"]])];

for (const [name, options, how] of REAL) test(`copied ${name}: every file, its hash and size, directories only the owner enters, and each side on its own afterwards`, async t => {
  const { source, copy } = await tree(t), records = [];
  await chmod(join(source, "objects"), 0o755);
  assert.equal(await copyTree(source, copy, "blobs", records, options), how);
  assert.deepEqual(records.map(one => [one.path, one.size, one.sha256.length]), [["blobs/first", 11, 64], ["blobs/objects/ab/third", 0, 64], ["blobs/objects/second", 12, 64]]);
  assert.deepEqual(await listFiles(copy), await listFiles(source));
  for (const folder of ["", "objects", "objects/ab"]) assert.equal((await stat(join(copy, folder))).mode & 0o777, 0o700, folder);
  await writeFile(join(source, "first"), "changed later"); await rm(join(source, "objects", "second"));
  assert.equal(await readFile(join(copy, "first"), "utf8"), "first bytes"); assert.equal(await readFile(join(copy, "objects", "second"), "utf8"), "second bytes");
});

test("an existing copy is not written into", async t => {
  const { source, copy } = await tree(t);
  await mkdir(copy); await writeFile(join(copy, "theirs"), "kept");
  for (const look of [APFS, ELSEWHERE]) await assert.rejects(() => copyTree(source, copy, "blobs", [], { look }), { code: "EEXIST" });
  assert.deepEqual(await readdir(copy), ["theirs"]);
});

test("a clone that is not what the source was is refused, and not made up for by an ordinary copy", async t => {
  const { root, source, copy } = await tree(t);
  const cases = [["one file more", 'echo more > "$3/more"', /differs from its source/], ["one file less", 'rm "$3/first"', /differs from its source/],
    ["one byte changed", 'printf "First bytes" > "$3/first"', /differs from its source/], ["a link in the place of a file", 'rm "$3/first"; ln -s /etc/hosts "$3/first"', /link or special file/]];
  for (const [what, body, says] of cases) {
    const records = [];
    await assert.rejects(() => instead(root, body).then(cp => copyTree(source, copy, "blobs", records, { look: APFS, cp })), says, what);
    assert.deepEqual(records, [], what);
    await rm(copy, { recursive: true });
  }
});

test("a source written to while it is copied is refused: a file more, a file less, another content", async t => {
  for (const [what, body] of [["more", 'echo more > "$2/more"'], ["less", 'rm "$2/first"'], ["changed", 'printf "First bytes" > "$2/first"']]) {
    const { root, source, copy } = await tree(t);
    await assert.rejects(async () => copyTree(source, copy, "blobs", [], { look: APFS, cp: await instead(root, body) }), /Source changed during backup/, what);
  }
});

test("a file that cannot be read is said by its own reason, whichever way it would have been copied", { skip: process.getuid?.() === 0 && "root reads every file" }, async t => {
  const { root, source, copy } = await tree(t); await chmod(join(source, "first"), 0);
  for (const look of [APFS, ELSEWHERE]) await assert.rejects(copyTree(source, copy, "blobs", [], { look }), { code: "EACCES" });
  assert.deepEqual(await readdir(root), ["source"], "nothing was begun");
});

test("cp failing half way: what it left is cleared, the files are copied one by one, and it is said to be an ordinary copy", async t => {
  const { root, source, copy } = await tree(t), records = [];
  const cp = await instead(root, 'echo half > "$3/half"; chmod 0500 "$3/objects"; exit 1');
  assert.equal(await copyTree(source, copy, "blobs", records, { look: APFS, cp }), "copy");
  assert.deepEqual(await listFiles(copy), await listFiles(source)); assert.equal(records.length, 3);
  assert.equal(await copyTree(source, join(root, "second"), "blobs", [], { look: APFS, cp: join(root, "no such cp") }), "copy");
});

test("whether it can clone is looked at beforehand, because cp -c does not say when it could not: macOS, one disk, APFS", async t => {
  const { root, source, copy } = await tree(t), cp = await instead(root, 'echo "cp must not run" >&2; exit 1');
  assert.equal(await canClone(source, root, APFS), true);
  const twoDisks = { ...APFS, stat: async path => ({ dev: path === source ? 1 : 2 }) }, otherSystem = { ...APFS, statfs: async () => ({ type: 24 }) };
  for (const [what, look] of [["not macOS", ELSEWHERE], ["two disks", twoDisks], ["not APFS", otherSystem]]) {
    assert.equal(await canClone(source, root, look), false, what);
    assert.equal(copied({ blobs: await copyTree(source, copy, "blobs", [], { look, cp }) }), "附件：普通复制", what);
    await rm(copy, { recursive: true });
  }
  assert.equal(copied({ blobs: "clone" }), "附件：克隆"); assert.equal(copied({ blobs: "clone", wiki: "copy" }), "附件：克隆；Wiki：普通复制");
});

test("on this Mac the temporary directory is one disk and APFS, so the clones above were clones", { skip: mac }, async t => {
  const { root, source } = await tree(t);
  assert.equal((await statfs(source)).type, 26); assert.equal((await lstat(source)).dev, (await lstat(root)).dev); assert.equal(await canClone(source, root), true);
});

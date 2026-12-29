// A patch written as a command, with other commands on the same line: the engine tells only a command, so what it changed is read from the line and from
// what `apply_patch` printed. The outputs are those of the program of Codex 0.170.
import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import { patchesOf } from "../src/command-patches.js";
import { mapWorkspaceEvent, mapWorkspaceItem } from "../src/workspace-map.js";

const binding = { nativeThreadId: "thread", sessionId: "session", projectId: "project", cwd: "/project" } as unknown as RuntimeBinding;
const update = (name: string, body = "@@\n one\n-two\n+TWO\n+more") => `*** Update File: ${name}\n${body}\n`;
const patch = (files: string, more = "") => `apply_patch <<'PATCH'${more}\n*** Begin Patch\n${files}*** End Patch\nPATCH\n`;
const went = (...lines: string[]) => `Success. Updated the following files:\n${lines.join("\n")}\n`;
const lost = (name: string) => `Failed to find expected lines in /project/${name}:\ntwo\n`;
const engine = (line: string) => `/bin/zsh -lc '${line.replaceAll("'", "'\\''")}'`;
function step(command: string, output: string | null, more: object = {}, detail = false) {
  const entry = mapWorkspaceItem({ id: "command", type: "commandExecution", command: engine(command), aggregatedOutput: output, status: "completed", exitCode: 0, cwd: "/project", ...more }, "turn", binding, "now", undefined, detail);
  return entry?.kind === "tool" ? entry : assert.fail("expected a tool");
}
const changed = (command: string, output: string | null, more: object = {}) => {
  const { files, changeTotals, patch: trouble } = step(command, output, more);
  return [files?.map(file => `${file.kind} ${file.path}${file.movedTo ? ` > ${file.movedTo}` : ""} +${file.added} -${file.removed}`) ?? null, changeTotals ? `${changeTotals.files} +${changeTotals.added} -${changeTotals.removed}` : null, trouble ?? null];
};

test("a patch with another command after it: the files it changed stand with the command, which is told as before", () => {
  const line = `${patch(update("web/cat.css"))}lsof -ti :8080`, entry = step(line, `${went("M web/cat.css")}4711\n`);
  assert.deepEqual([entry.preview, entry.nativeKind, entry.name], ["lsof -ti :8080", "commandExecution", "Command"]);
  assert.deepEqual([entry.files, entry.changeTotals, entry.filesTruncated], [[{ path: "web/cat.css", kind: "update", added: 2, removed: 1 }], { files: 1, added: 2, removed: 1 }, false]);
  assert.ok(!("patch" in entry));
  // The lines of the change only for who opens it.
  assert.match(step(line, went("M web/cat.css"), {}, true).files![0]!.diff!, /^@@\n one\n-two\n\+TWO/);
  // As it happens, too.
  const live = mapWorkspaceEvent("item/completed", { threadId: "thread", turnId: "turn", item: { id: "c", type: "commandExecution", command: line, aggregatedOutput: went("M web/cat.css"), status: "completed", exitCode: 0 } }, binding, "now");
  assert.equal(live?.kind === "entry" && live.entry.kind === "tool" && live.entry.files?.length, 1);
});

test("each kind of change is counted, a patch alone and several on one line too", () => {
  const all = `${update("a.txt")}*** Add File: demo/new.txt\n+hello\n+there\n*** Delete File: c.txt\n*** Update File: b.txt\n*** Move to: demo/b2.txt\n@@\n-y\n+z\n`;
  assert.deepEqual(changed(`${patch(all)}npm test`, `${went("A demo/new.txt", "M a.txt", "M demo/b2.txt", "D c.txt")}ok\n`),
    [["update a.txt +2 -1", "add demo/new.txt +2 -0", "delete c.txt +0 -0", "update b.txt > demo/b2.txt +1 -1"], "4 +5 -2", null]);
  assert.deepEqual(changed(patch(update("a.txt")), went("M a.txt")), [["update a.txt +2 -1"], "1 +2 -1", null]);
  assert.deepEqual(changed(`${patch(update("a.txt"))}${patch(update("b.txt"))}ls`, went("M a.txt") + went("M b.txt")), [["update a.txt +2 -1", "update b.txt +2 -1"], "2 +4 -2", null]);
  // The first piece may stand without its `@@`, and a line put in may look like a header.
  assert.deepEqual(changed(`${patch(update("a.txt", " one\n-two\n+*** Update File: x\n@@\n+end\n*** End of File"))}ls`, went("M a.txt"))[0], ["update a.txt +2 -1"]);
  assert.deepEqual(changed(`${patch(update("a.txt"))}ls`, went("M a.txt").replaceAll("\n", "\r\n"))[0], ["update a.txt +2 -1"], "from a terminal");
  assert.deepEqual(changed(`printf working; ${patch(update("a.txt"))}ls`, `working${went("M a.txt")}`)[0], ["update a.txt +2 -1"], "what came before it ended without a new line");
});

test("a name is that of the directory the patch ran in; where that is not sure the file is counted, not named", () => {
  const ran = (before: string, more: object = {}) => changed(`${before}${patch(update("cat.css"))}ls`, went("M cat.css"), more)[0];
  assert.deepEqual(ran("cd web && "), ["update web/cat.css +2 -1"]);
  assert.deepEqual(ran("cd 'my web'\ncd src; "), ["update my web/src/cat.css +2 -1"]);
  assert.deepEqual(ran("", { cwd: "/project/web" }), ["update web/cat.css +2 -1"]);
  assert.deepEqual(ran("(cd web && ls); "), ["update cat.css +2 -1"]);
  assert.deepEqual(ran("cd web && cd src && "), ["update web/src/cat.css +2 -1"]);
  // It went there only if what stands before it went well: known when the patch, too, only ran then.
  assert.deepEqual(ran("[ -d web ] && cd web && "), ["update web/cat.css +2 -1"]);
  for (const before of ['cd "$WHERE" && ', "cd - && ", "cd ~/x && ", "pushd web\n", "cd\n", "cd /elsewhere && ", "[ -d web ] && cd web\n", "[ -d web ] && cd web && ls; ", "ls || cd web; "]) assert.deepEqual(ran(before), ["update null +2 -1"], before);
  // In a pipe or in the background it moves only itself.
  for (const before of ["cd web | cat; ", "cd web & ", "ls | cd web; "]) assert.deepEqual(ran(before), ["update cat.css +2 -1"], before);
  // The shell says that it did not go; the patch was then made where it stood.
  for (const said of ["zsh:cd:1: no such file or directory: web\n", "/bin/bash: line 1: cd: web: No such file or directory\n"]) assert.deepEqual(changed(`cd web\n${patch(update("cat.css"))}ls`, said + went("M cat.css"))[0], ["update null +2 -1"], said);
});

test("a report counts for the patch with the same files, and one file is one, however often it is named", () => {
  // The first did not go in; what stands there is the second's.
  assert.deepEqual(changed(`${patch(update("a.txt"))}${patch(update("a.txt") + update("b.txt"))}ls`, lost("a.txt") + went("M a.txt", "M b.txt")), [["update a.txt +2 -1", "update b.txt +2 -1"], "2 +4 -2", "incomplete"]);
  assert.deepEqual(changed(`${patch(update("a.txt") + update("a.txt", "@@\n-x\n+y"))}ls`, went("M a.txt", "M a.txt")), [["update a.txt +3 -2"], "1 +3 -2", null]);
  assert.deepEqual(changed(`${patch(update("a.txt"))}${patch(update("a.txt"))}ls`, went("M a.txt") + went("M a.txt")), [["update a.txt +4 -2"], "1 +4 -2", null]);
  assert.deepEqual(changed(`${patch("*** Delete File: a.txt\n*** Add File: a.txt\n+one\n+two\n")}ls`, went("A a.txt", "D a.txt")), [["update a.txt +2 -0"], "1 +2 -0", null], "written anew");
  assert.deepEqual(changed(`${patch("*** Add File: a.txt\n+one\n")}${patch(update("a.txt"))}ls`, went("A a.txt") + went("M a.txt")), [["update a.txt +3 -1"], "1 +3 -1", null]);
  assert.deepEqual(changed(`${patch("*** Update File: a.txt\n*** Move to: b.txt\n@@\n-y\n+z\n")}${patch(update("b.txt"))}ls`, went("M b.txt") + went("M b.txt")), [["update a.txt > b.txt +3 -2"], "1 +3 -2", null]);
  assert.deepEqual(changed(`${patch(update("a.txt"))}${patch("*** Delete File: a.txt\n")}ls`, went("M a.txt") + went("D a.txt")), [["delete a.txt +0 -0"], "1 +0 -0", null]);
  // Where the names are not sure, two of the same are not known to be one.
  assert.deepEqual(changed(`cd "$A"; ${patch(update("a.txt"))}cd "$B"; ${patch(update("a.txt"))}ls`, went("M a.txt") + went("M a.txt"))[1], "2 +4 -2");
});

test("a patch that did not go in changed nothing, and that is said, however the command after it ended", () => {
  assert.deepEqual(changed(`${patch(update("a.txt"))}npm test`, `${lost("a.txt")}ok\n`), [null, null, "failed"]);
  assert.deepEqual(changed(`${patch(update("a.txt"), " && npm test")}`, lost("a.txt"), { status: "failed", exitCode: 1 }), [null, null, "failed"]);
  assert.deepEqual(changed(`${patch(update("a.txt"), " 2>&1")}ls`, lost("a.txt")), [null, null, "failed"], "its words are still there");
  assert.deepEqual(changed(`cat log\n${patch(update("a.txt"))}`, `${went("M other.txt")}${lost("a.txt")}`), [null, null, "failed"], "the words of another one are not its own");
  // Stopped half-way, the files before are changed already, and nothing says which.
  assert.deepEqual(changed(`${patch(`*** Add File: new.txt\n+x\n${update("a.txt")}`)}ls`, lost("a.txt")), [null, null, "incomplete"]);
  assert.deepEqual(changed(`${patch(update("a.txt"))}${patch(update("b.txt"))}ls`, went("M a.txt") + lost("b.txt")), [["update a.txt +2 -1"], "1 +2 -1", "incomplete"]);
  assert.deepEqual(changed(`${patch(update("a.txt"))}${patch(update("a.txt"))}ls`, went("M a.txt") + lost("a.txt")), [["update a.txt +2 -1"], "1 +2 -1", "incomplete"], "the same one again, once");
  // It went in, and what came after it failed.
  assert.deepEqual(changed(`${patch(update("a.txt"))}npm test`, `${went("M a.txt")}1 failing\n`, { status: "failed", exitCode: 1 }), [["update a.txt +2 -1"], "1 +2 -1", null]);
});

test("where it cannot be known nothing is said", () => {
  const line = `${patch(update("a.txt"))}npm test`, nothing = [null, null, null];
  assert.deepEqual(changed(line, went("M a.txt"), { status: "inProgress", exitCode: null }), nothing, "still running");
  assert.deepEqual(changed(line, lost("a.txt"), { status: "declined", exitCode: null }), nothing, "not allowed: it did not run");
  for (const output of [null, "", "x\n".repeat(200_000)]) assert.deepEqual(changed(line, output), nothing);
  assert.deepEqual(changed(`${patch(update("a.txt"), " >/dev/null 2>&1")}ls`, "a.txt\n"), nothing, "its words went elsewhere");
  for (const gap of ["…1234 tokens truncated…", "… 20 chars truncated …"]) assert.deepEqual(changed(line, `one\n${gap}\nok\n`), nothing, "a piece is missing");
  // The shell fills the name in, and the report has it filled in.
  assert.deepEqual(changed(`${patch(update("$D/a.txt")).replace("'PATCH'", "PATCH")}ls`, went("M web/a.txt")), nothing);
  assert.deepEqual(changed(`${patch(update("$D/a.txt"))}ls`, lost("$D/a.txt")), [null, null, "failed"], "nothing is filled in between quotes");
  for (const other of ["npm test", "cat <<'E'\n*** Begin Patch\n*** Update File: a.txt\n*** End Patch\nE", `echo "${patch(update("a.txt"))}"`]) assert.deepEqual(changed(other, went("M a.txt")), nothing, other);
});

test("the scene gets the same files, by their full paths", () => {
  const line = `cd web && ${patch(`${update("a.txt")}*** Update File: b.txt\n*** Move to: c.txt\n@@\n-y\n+z\n`)}ls`;
  assert.deepEqual(patchesOf(line, went("M a.txt", "M c.txt"), "/project")?.changes.map(change => [change.path, change.kind.move_path]), [["/project/web/a.txt", null], ["/project/web/b.txt", "/project/web/c.txt"]]);
  assert.equal(patchesOf("npm test", "ok", "/project"), null);
});

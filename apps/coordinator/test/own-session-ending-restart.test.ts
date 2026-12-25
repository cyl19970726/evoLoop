// The service is started again while a Turn runs, killed or stopped as usual: the Turn has no end on record, and the command
// its agent was running is still found and stopped by a later press.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { at, crash, mine, ok, restart, rows, until } from "./own-session-harness.js";

const alive = (pid: number) => { try { return !execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)]).toString().trim().startsWith("Z"); } catch { return false; } };
/** An id is given to somebody else once its process is gone. With when it started, it is that very process or none. */
const startOf = (pid: number) => { try { return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)]).toString().trim(); } catch { return ""; } };

let number = 0;
for (const [restarted, again] of [["killed", crash], ["stopped as usual", restart]] as const)
  for (const how of ["keep", "discard"] as const) test(`${how}: a command of a Turn under way when the service was ${restarted} is stopped`, async t => {
    // Writes seldom: that it is at work does not show in the files for long stretches.
    const file = at(`running-${number += 1}.pid`), id = randomUUID();
    writeFileSync(at("command.sh"), `echo $$ > '${file}'; echo a > a.txt; for i in 1 2 3 4 5 6 7; do sleep 12; echo $i >> a.txt; done`);
    await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "跑脚本", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
    await until("at work", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "working");
    const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
    const pid = Number(await until("the command runs", async () => existsSync(file) ? readFileSync(file, "utf8").trim() : "", value => !!value));
    const started = startOf(pid);
    // By now it should be gone.
    t.after(() => { if (started && startOf(pid) === started) try { process.kill(-pid, "SIGKILL"); } catch { /* it ended meanwhile */ } });
    await again();
    assert.ok(alive(pid), "the command goes on over the restart");
    await until(how, async () => {
      const view = await ok(`/own-sessions/${id}`);
      const expectedTree = how === "keep" ? null : (await ok(`/own-sessions/${id}/ending`)).tree;
      return (await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree, how })).body;
    }, value => value.state === (how === "keep" ? "kept" : "ending") || value.state === "ended");
    assert.ok(!alive(pid), "the Session counts as put aside or ending while its command runs");
    if (how === "discard") {
      await until("ended", () => ok(`/own-sessions/${id}`), value => value.state === "ended");
      assert.equal(existsSync(record!.cwd), false);
    }
  });

import assert from "node:assert/strict";
import test from "node:test";
import { DomainError } from "@evoloop/contracts/ports";
import { faultCode, projectFaultLog } from "../src/fault-log.js";

test("the code names what failed, never the text of a foreign error", () => {
  assert.equal(faultCode(new DomainError("NOT_FOUND", "Project does not exist")), "NOT_FOUND");
  assert.equal(faultCode(Object.assign(new Error("deadlock detected"), { code: "40P01" })), "40P01");
  // The pool has no code for these two; without a name of their own the log could not tell a full pool from any other fault.
  assert.equal(faultCode(new Error("timeout exceeded when trying to connect")), "DB_POOL_TIMEOUT");
  assert.equal(faultCode(new Error("Connection terminated unexpectedly")), "DB_CONNECTION_LOST");
  assert.equal(faultCode(new TypeError("cannot read 'secret-value'")), "TypeError");
  assert.equal(faultCode("text"), "Error");
});

test("one line per project and code: again when it comes back after a pause, or once per window", () => {
  let time = 0;
  const lines: string[] = [];
  const log = projectFaultLog("Session line tick", "inspect it.", line => lines.push(line), { windowMs: 600_000, quietMs: 60_000, now: () => time });
  const gone = new DomainError("NOT_FOUND", "Project does not exist");
  for (let tick = 0; tick < 100; tick++) { log(gone, "p1"); time += 2000; }
  assert.equal(lines.length, 1, "200 s of the same failure is one line");
  assert.match(lines[0]!, /^Session line tick failed: project=p1 code=NOT_FOUND/);
  log(gone, "p2");
  assert.equal(lines.length, 2, "another project is its own line");
  log(Object.assign(new Error("deadlock detected"), { code: "40P01" }), "p1");
  assert.match(lines[2]!, /project=p1 code=40P01/, "another failure of the same project is written at once");
  assert.doesNotMatch(lines[2]!, /deadlock detected/);
  for (let tick = 0; tick < 210; tick++) { log(gone, "p1"); time += 2000; }
  assert.equal(lines.length, 4, "still failing after the window: one more line");
  assert.match(lines[3]!, /\d+ more since the last line/);
  time += 61_000;
  log(gone, "p1");
  assert.equal(lines.length, 5, "it had stopped and came back: written at once");
  log(new Error("x"));
  assert.match(lines[5]!, /project=none code=Error/, "a failure before any project was reached says so");
});

// What unit-test-runner.mjs has to know of a file while it still runs, one line of JSON each. It is loaded twice over, with `--import` and as a reporter.
// That a test ended is written down in the moment, by Node's own synchronous word of it: a reporter hears nothing between tests that wait for nothing, and
// nothing at all when one of them exits. Why a test failed, and the counts, Node keeps back until the file exits; one that does not exit never says them.
import { subscribe } from "node:diagnostics_channel";
import fs from "node:fs";
import { inspect } from "node:util";

// Taken before a test can put its own in their place. `appendFileSync` would not do: it goes by way of `fs.writeFileSync`.
const { openSync, writeSync } = fs, to = new URL(import.meta.url).searchParams.get("to");
/** One process writes, the first: another that a test starts with the same options, or a thread, has tests of its own. */
const fd = (() => { try { return openSync(to, "wx"); } catch (error) { if (error.code === "EEXIST") return null; throw error; } })();
const note = line => { if (fd !== null) writeSync(fd, `${JSON.stringify(line)}\n`); };
const words = error => { const cause = error?.code === "ERR_TEST_FAILURE" ? error.cause : error; return typeof cause === "string" ? cause : inspect(cause); };

const ids = new WeakMap(), threw = new Map(), key = ({ file, nesting, name }) => `${file}:${nesting}:${name}`; let last = 0;
const hear = (event, act) => subscribe(`tracing:node.test:${event}`, message => { if (message.name !== "<root>") act(message); });
hear("start", message => { ids.set(message, last += 1); if (message.type === "test") note({ began: last, name: message.name }); });
hear("error", message => { threw.set(key(message), words(message.error)); });
hear("end", message => { note({ ended: ids.get(message), type: message.type, name: message.name, threw: threw.get(key(message)) }); threw.delete(key(message)); });

const counted = data => data.details?.type === "suite" ? "suites" : data.skip !== undefined ? "skipped" : data.todo !== undefined ? "todo" : null;

export default async function* (source) {
  for await (const { type, data } of source) {
    if (type === "test:pass") note({ counted: counted(data) ?? "passed", name: data.name });
    else if (type === "test:fail") {
      const { error } = data.details, forLater = data.todo !== undefined || error?.failureType === "subtestsFailed";
      note({ counted: counted(data) ?? "failed", name: data.name, ...(forLater ? {} : { failed: data.name, why: words(error) }) });
    } else if (type === "test:summary") note({ counts: data.counts, success: data.success });
  }
}

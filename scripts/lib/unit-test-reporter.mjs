// What unit-test-runner.mjs has to know of a file while it still runs, one line of JSON each. `ended` comes the moment a test is over, a subtest too. Node's own `spec` report keeps why a test failed, and the
// counts, back until the file exits; one that does not exit never says them.
import { inspect } from "node:util";

const counted = data => data.details?.type === "suite" ? "suites" : data.skip !== undefined ? "skipped" : data.todo !== undefined ? "todo" : null;

export default async function* (source) {
  for await (const { type, data } of source) {
    const key = data?.name === undefined ? null : `${data.file}:${data.line}:${data.column}:${data.name}`;
    let line = null;
    if (type === "test:dequeue") line = { began: key, name: data.name };
    else if (type === "test:complete") line = { ended: key };
    else if (type === "test:pass") line = { counted: counted(data) ?? "passed" };
    else if (type === "test:fail") {
      const { error } = data.details, cause = error?.cause ?? error;
      line = { counted: counted(data) ?? "failed", ...(error?.failureType === "subtestsFailed" ? {} : { failed: data.name, why: typeof cause === "string" ? cause : inspect(cause) }) };
    } else if (type === "test:summary" && !data.file) line = { counts: data.counts };
    if (line) yield `${JSON.stringify(line)}\n`;
  }
}

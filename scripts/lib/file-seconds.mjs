// A reporter for `node --test`, beside the usual one: at the end one line with the seconds of every file that took five or more, in the shape
// of unit-test-times.json, to be copied there when the CI groups drift apart.
import { relative } from "node:path";

export default async function* fileSeconds(events) {
  const took = new Map();
  for await (const { type, data } of events)
    if ((type === "test:pass" || type === "test:fail") && data.nesting === 0 && data.file) took.set(data.file, (took.get(data.file) ?? 0) + data.details.duration_ms / 1000);
  const long = [...took].map(([file, seconds]) => [relative(process.cwd(), file), Math.round(seconds)]).filter(([, seconds]) => seconds >= 5).sort();
  yield `unit test file seconds: ${JSON.stringify(Object.fromEntries(long))}\n`;
}

// An agent that writes a file by itself, in a thread of its own: also while the test is in the middle of its calls to the system. Told `late`, it begins so
// many milliseconds after it was asked. Answers how it went.
import fs from "node:fs";
import { parentPort } from "node:worker_threads";

const spin = ms => { for (const till = performance.now() + ms; performance.now() < till;); };
const write = (file, text) => { spin(Math.random() * 2); fs.writeSync(file, text, 0); fs.closeSync(file); };
export const ways = {
  "over the old one": (at, text) => fs.writeFileSync(at, text),
  "another in its place": (at, text) => { fs.writeFileSync(`${at}.agent`, text); fs.renameSync(`${at}.agent`, at); },
  "emptied, then written": (at, text) => write(fs.openSync(at, "w"), text),
  "open from before": (at, text) => { const file = fs.openSync(at, "r+"); spin(Math.random() * 2); fs.ftruncateSync(file, 0); write(file, text); },
  "taken away, then anew": (at, text) => { fs.rmSync(at, { force: true }); spin(Math.random()); fs.writeFileSync(at, text); },
};
parentPort?.on("message", ({ id, at, text, how, late }) => { spin(late); let went = "written"; try { ways[how](at, text); } catch (error) { went = error.code; } parentPort?.postMessage({ id, went }); });

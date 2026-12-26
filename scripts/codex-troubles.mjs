#!/usr/bin/env node
// Does this Codex still say by itself that it does not know a model, and report a compaction, the way the service reads it
// (docs/architecture/codex-integration.md, 引擎跑歪了)? Neither is in its schema, so codex-conformance.mjs cannot tell. Run it before an upgrade.
// It starts the program with an empty home of its own against a stand-in for the model on this machine: no sign-in, no quota.
// Build packages first (`npm run build:packages`).
//
//   npm run codex:troubles -- --bin /path/to/codex
//
// Exit codes: 0 as the service reads it; 1 something is different; 2 usage, or the program did not get that far.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

/** Answers every request with "OK", in the form of the Responses API. */
const model = createServer((request, response) => {
  request.resume().on("end", () => {
    if (request.method !== "POST") return response.writeHead(404).end();
    const id = `r-${Math.random()}`, item = { type: "message", id: `m-${id}`, role: "assistant", content: [{ type: "output_text", text: "OK" }] };
    const usage = { input_tokens: 10, output_tokens: 1, total_tokens: 11, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [{ type: "response.created", response: { id } }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { id, output: [], usage } }])
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
});

async function troubles(bin, unknownModel) {
  const home = mkdtempSync(join(tmpdir(), "evoloop-codex-troubles-")), cwd = join(home, "work"), problems = [];
  let engine = null;
  try {
    await new Promise(done => model.listen(0, "127.0.0.1", done));
    mkdirSync(cwd); mkdirSync(join(home, "codex"));
    writeFileSync(join(home, "codex", "config.toml"), `model_provider = "standin"\ncheck_for_update_on_startup = false\n[model_providers.standin]\nname = "standin"\nbase_url = "http://127.0.0.1:${model.address().port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`);
    engine = spawn(bin, ["app-server"], { cwd, stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: join(home, "codex") } });
    const heard = []; let last = 0, failed = null;
    engine.on("error", error => { failed = error; }); engine.stdin.on("error", () => {});
    createInterface({ input: engine.stdout }).on("line", line => { try { heard.push(JSON.parse(line)); } catch { /* not a message */ } });
    const until = async (what, found) => {
      for (const end = Date.now() + 30_000; Date.now() < end && !failed && engine.exitCode === null; await wait(20)) { const message = heard.find(found); if (message) return message; }
      throw new Error(`${what}: ${failed?.message ?? (engine.exitCode === null ? "no answer" : `the program ended with ${engine.exitCode}`)}`);
    };
    const call = async (method, params) => {
      const id = last += 1; engine.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      const answer = await until(method, message => message.id === id && !message.method);
      if (answer.error) throw new Error(`${method}: ${answer.error.message}`);
      return answer.result;
    };
    /** What is said from the request to the end of its Turn. */
    const turn = async (method, params) => {
      const from = heard.length; await call(method, params);
      await until(`the end of ${method}`, message => message.method === "turn/completed" && heard.indexOf(message) >= from); await wait(300);
      return heard.slice(from).filter(message => message.method);
    };
    const place = (said, method, type) => said.findIndex(message => message.method === method && (!type || message.params?.item?.type === type));
    const names = said => said.filter(message => message.method === "warning").map(message => unknownModel(message.params?.message)).filter(name => name !== undefined);
    const check = (good, problem) => { if (!good) problems.push(problem); };

    await call("initialize", { clientInfo: { name: "evoloop-codex-troubles", title: null, version: "0" }, capabilities: { experimentalApi: true } });
    engine.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    const known = (await call("model/list", { limit: 100 })).data[0].model;
    for (const name of [known, "no-such-model"]) {
      const { thread } = await call("thread/start", { cwd, model: name, sandbox: "read-only", approvalPolicy: "never" });
      for (const nth of [1, 2]) {
        const said = await turn("turn/start", { threadId: thread.id, input: [{ type: "text", text: "hi" }] }), found = names(said);
        if (name === known) { check(!found.length, `it says it does not know ${known}, which is in its own catalog`); continue; }
        check(found.length > 0, `Turn ${nth}: it does not say that it does not know the model. Its warnings: ${JSON.stringify(said.filter(message => message.method === "warning").map(message => message.params?.message))}`);
        check(found.every(value => value === name), `Turn ${nth}: the model's name was read as ${JSON.stringify(found)}`);
        check(!found.length || said.find(message => message.method === "warning").params.threadId === thread.id, `Turn ${nth}: it does not say which Thread the sentence is about`);
        check(place(said, "item/started", "userMessage") >= 0, `Turn ${nth}: no userMessage item, which tells a Turn somebody spoke in from one that only compacts`);
      }
      const said = await turn("thread/compact/start", { threadId: thread.id });
      const done = place(said, "item/completed", "contextCompaction");
      check(place(said, "item/started", "contextCompaction") >= 0 && done >= 0, "a compaction is not reported as a contextCompaction item that starts and completes");
      check(done < 0 || !said.slice(done).some(message => message.method === "thread/tokenUsage/updated"), "after a compaction completed it still reports what the compaction itself used");
      check(place(said, "item/started", "userMessage") < 0, "a Turn that only compacts has a userMessage item");
    }
  } finally {
    if (engine && engine.exitCode === null && engine.pid) { const gone = new Promise(done => engine.once("exit", done)); engine.kill(); await Promise.race([gone, wait(5000).then(() => engine.kill("SIGKILL"))]); }
    model.closeAllConnections(); model.close(); rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return problems;
}

let bin;
try { bin = parseArgs({ options: { bin: { type: "string" } } }).values.bin; } catch { /* said below */ }
if (!bin || !isAbsolute(bin)) { console.error("usage: codex-troubles --bin <absolute path>"); process.exit(2); }
try {
  const { unknownModel } = await import(new URL("../packages/adapter-codex-app-server/dist/index.js", import.meta.url).href);
  const problems = await troubles(bin, unknownModel);
  console.log(problems.length ? `Different from what the service reads:\n${problems.map(problem => `- ${problem}`).join("\n")}` : "As the service reads it.");
  process.exitCode = problems.length ? 1 : 0;
} catch (error) { console.error(`did not get that far: ${error.message}`); process.exitCode = 2; }

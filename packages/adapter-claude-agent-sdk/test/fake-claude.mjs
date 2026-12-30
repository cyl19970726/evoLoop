// Fake Claude Code CLI for adapter tests. It speaks the stream-json control protocol the pinned SDK uses and
// never calls any model API. FAKE_CLAUDE_MODE selects the scripted behaviour; FAKE_CLAUDE_LOG records argv and
// the environment variable names (never values) this process received; FAKE_CLAUDE_HEARD records every user message as it came in.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "--version") { process.stdout.write(`${process.env.FAKE_CLAUDE_VERSION ?? "9.8.7-fake"} (Claude Code)\n`); process.exit(0); }
const flag = name => {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === `--${name}`) return args[index + 1] ?? "";
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return null;
};
const all = name => args.flatMap((arg, index) => arg === `--${name}` ? [args[index + 1] ?? ""] :
  arg.startsWith(`--${name}=`) ? [arg.slice(name.length + 3)] : []);
const mode = process.env.FAKE_CLAUDE_MODE ?? "ok";
const settings = Object.assign({}, ...all("settings").map(value => { try { return JSON.parse(value); } catch { return {}; } }));
// Like the real CLI: bundled skills go with disableBundledSkills, the built-in plugin's stay; skillOverrides "off"
// hides bundled, built-in plugin and project `.claude/skills` skills but not skills of plugins passed in.
const BUNDLED_SKILLS = ["update-config", "simplify", "code-review"];
const BUILTIN_PLUGIN_SKILLS = ["doctor"];
const projectSkillsDir = join(process.cwd(), ".claude", "skills");
const projectSkills = (flag("setting-sources") ?? "").split(",").includes("project") && existsSync(projectSkillsDir)
  ? readdirSync(projectSkillsDir).filter(name => existsSync(join(projectSkillsDir, name, "SKILL.md"))).sort() : [];
const nativeSkills = [...(settings.disableBundledSkills === true ? [] : BUNDLED_SKILLS), ...BUILTIN_PLUGIN_SKILLS, ...projectSkills]
  .filter(name => settings.skillOverrides?.[name] !== "off");
// Plugin skills are reported as <plugin>:<skill>; a directory that does not load is an error entry.
const pluginDirs = [...all("plugin-dir"), ...all("plugin-dir-no-mcp")];
const plugins = [], pluginSkills = [], pluginErrors = [];
pluginDirs.forEach((dir, index) => {
  try {
    const { name } = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8"));
    plugins.push({ name, path: dir });
    for (const skill of readdirSync(join(dir, "skills"))) if (existsSync(join(dir, "skills", skill, "SKILL.md"))) pluginSkills.push(`${name}:${skill}`);
  } catch { pluginErrors.push({ plugin: `inline[${index}]`, type: "path-not-found", message: `not loaded: ${dir}`, path: dir }); }
});
// Like the real CLI with a claude.ai login: the account's connectors attach unless the setting or the variable is off.
const connectorsOff = process.env.ENABLE_CLAUDEAI_MCP_SERVERS === "false" || settings.disableClaudeAiConnectors === true;
const mcpServers = connectorsOff ? [] : [{ name: "claude.ai Fake Docs", status: "connected" }];
let initialized = false;
const configDir = process.env.CLAUDE_CONFIG_DIR;
const resumed = flag("resume"), fixed = flag("session-id");
const sessionId = resumed ?? fixed ?? randomUUID();
if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
  pid: process.pid, argv: args, cwd: realpathSync(process.cwd()), envKeys: Object.keys(process.env).sort(), configDir,
  disableMemory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null, evoloopSessionId: process.env.EVOLOOP_SESSION_ID ?? null, clientApp: process.env.CLAUDE_AGENT_SDK_CLIENT_APP ?? null,
  claudeAiConnectors: process.env.ENABLE_CLAUDEAI_MCP_SERVERS ?? null,
  ...(mode === "project-time" ? { dateOffset: execFileSync("date", ["+%z"], { encoding: "utf8" }).trim() } : {}),
}) + "\n");

const out = value => process.stdout.write(JSON.stringify(value) + "\n");
const sessions = join(configDir, "fake-sessions");
mkdirSync(sessions, { recursive: true });
const statePath = join(sessions, `${sessionId}.json`);
// Like the real CLI: the transcript lives under projects/<cwd with every non-alphanumeric character as "-">/<id>.jsonl,
// and its existence decides whether a fixed ID is taken or a resume finds the conversation.
const transcriptDir = join(configDir, "projects", realpathSync(process.cwd()).replace(/[^A-Za-z0-9]/g, "-"));
const transcript = join(transcriptDir, `${sessionId}.jsonl`);
if (fixed && existsSync(transcript)) { process.stderr.write(`Session ID ${sessionId} is already in use\n`); process.exit(1); }
if (resumed && !existsSync(transcript)) { process.stderr.write(`No conversation found with session ID: ${resumed}\n`); process.exit(1); }
let total = resumed && existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")).total : 0;
let pending = null, current = null;

// Like the real CLI 2.1.319 with --include-partial-messages: the raw model events of one message, each finished block repeated as an assistant
// message of its own just before its content_block_stop, all under one message ID.
const stream = event => out({ type: "stream_event", event, parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId });
const written = (type, text) => type === "text" ? { type: "text_delta", text } : { type: "thinking_delta", thinking: text };
const whole = (id, block) => out({ type: "assistant", parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId,
  message: { id, type: "message", role: "assistant", model: "claude-fake-1", content: [block], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
const streamed = (id, blocks, ends = true) => {
  stream({ type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-fake-1", content: [] } });
  blocks.forEach(([type, parts, value], index) => {
    stream({ type: "content_block_start", index, content_block: type === "text" ? { type, text: "" } : type === "thinking" ? { type, thinking: "" } : value });
    for (const part of parts) stream({ type: "content_block_delta", index, delta: type === "tool_use" ? { type: "input_json_delta", partial_json: part } : written(type, part) });
    if (ends) whole(id, value ?? (type === "text" ? { type, text: parts.join("") } : { type, thinking: parts.join(""), signature: "sig-private" }));
    stream({ type: "content_block_stop", index });
  });
  stream({ type: "message_stop" });
};

const assistant = (content, extra = {}) => out({ type: "assistant", parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId,
  message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "claude-fake-1", content,
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }, ...extra });
// Like the real CLI 2.1.319: a result echoes the uuid of the prompt it answers; FAKE_CLAUDE_NO_ECHO=1 acts as an
// older producer that echoes nothing.
const echo = () => current && process.env.FAKE_CLAUDE_NO_ECHO !== "1" ? { user_message_uuid: current, user_message_uuids: [current] } : {};
const result = fields => out({ type: "result", duration_ms: 5, duration_api_ms: 4, num_turns: 1, stop_reason: "end_turn",
  total_cost_usd: total, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 },
  modelUsage: {}, permission_denials: [], uuid: randomUUID(), session_id: sessionId, ...echo(), ...fields });
// FAKE_CLAUDE_QUEUED_NOTIFICATION=1: like a resumed real CLI holding a background-task notification queued after the
// previous Turn, it first answers that notification (no model call, no echo) and only then the prompt.
let notificationQueued = process.env.FAKE_CLAUDE_QUEUED_NOTIFICATION === "1";
const persist = () => {
  writeFileSync(statePath, JSON.stringify({ total }));
  mkdirSync(transcriptDir, { recursive: true });
  appendFileSync(transcript, JSON.stringify({ type: "fake-transcript-entry" }) + "\n");
};

// FAKE_CLAUDE_ANSWER_BLOCK=1: like the real CLI, the closing answer is first streamed as an assistant text block and then
// repeated as the result text.
const answerBlock = answer => { if (process.env.FAKE_CLAUDE_ANSWER_BLOCK === "1") assistant([{ type: "text", text: answer }]); };

function turn(message) {
  const text = typeof message.message?.content === "string" ? message.message.content : "";
  if (process.env.FAKE_CLAUDE_HEARD) appendFileSync(process.env.FAKE_CLAUDE_HEARD, JSON.stringify(message) + "\n");
  // What is handed over is marked as what was written; without the mark every test that goes through here fails.
  if (message.client_composed !== true) { process.stderr.write("a message came without client_composed\n"); process.exit(86); }
  if (!initialized) {
    initialized = true;
    out({ type: "system", subtype: "init", uuid: randomUUID(), session_id: sessionId, cwd: realpathSync(process.cwd()),
      apiKeySource: "none", claude_code_version: "0.0.0-fake", tools: [], mcp_servers: mcpServers, model: "claude-fake-1",
      permissionMode: "bypassPermissions", slash_commands: [], output_style: "default",
      skills: [...nativeSkills, ...pluginSkills], plugins, ...(pluginErrors.length ? { plugin_errors: pluginErrors } : {}) });
  }
  if (notificationQueued) {
    notificationQueued = false;
    out({ type: "result", subtype: "success", is_error: false, result: "", duration_ms: 1, duration_api_ms: 0, num_turns: 0,
      stop_reason: null, total_cost_usd: total, modelUsage: {}, permission_denials: [], origin: { kind: "task-notification" },
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      uuid: randomUUID(), session_id: sessionId });
  }
  current = message.uuid ?? null;
  persist();
  if (mode === "crash") process.exit(3);
  if (mode === "hang") { assistant([{ type: "text", text: "Working on it" }]); pending = message; return; }
  if (mode === "auth") {
    assistant([{ type: "text", text: "API Error: 401 /private/credential/path" }], { error: "authentication_failed" });
    result({ subtype: "success", is_error: true, result: "API Error: 401 /private/credential/path", api_error_status: 401 });
    return;
  }
  if (mode === "budget") { total += 0.5; persist(); result({ subtype: "error_max_budget_usd", is_error: true, errors: ["budget reached in /private/work"] }); return; }
  if (mode === "context") { result({ subtype: "error_during_execution", is_error: true, terminal_reason: "prompt_too_long", errors: ["Prompt is too long"] }); return; }
  if (mode === "stream") {
    if (!args.includes("--include-partial-messages")) { process.stderr.write("partial messages were not asked for\n"); process.exit(1); }
    const tool = `toolu_${randomUUID()}`, answer = ["All ", "is ", "done."];
    streamed("msg_a", [["thinking", ["Plan: ", "read."]], ["text", ["Reading ", "the ", "task"]],
      ["tool_use", ['{"file_path":"/private/', 'secret.txt"}'], { type: "tool_use", id: tool, name: "Read", input: { file_path: "/private/secret.txt" } }]]);
    out({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "SUBAGENT TEXT" } }, parent_tool_use_id: tool, uuid: randomUUID(), session_id: sessionId });
    out({ type: "user", parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId, message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: "SECRET", is_error: false }] } });
    streamed("msg_b", [["text", ["All ", "is "]]], false); // the connection broke; the CLI asks again
    streamed("msg_c", [["text", answer]]);
    total += 0.01; persist();
    result({ subtype: "success", is_error: false, result: answer.join(""), terminal_reason: "completed" });
    return;
  }
  if (mode === "stream-crash") {
    stream({ type: "message_start", message: { id: "msg_a" } }); stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    process.stdout.write(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Half a" } }, parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId }) + "\n", () => process.exit(3));
    return;
  }
  if (mode === "steps") {
    // Steps one after another: text, a tool call answered by its result, a tool call answered by an error, the closing answer.
    assistant([{ type: "text", text: "Reading the task" }]);
    const ok = `toolu_${randomUUID()}`, bad = `toolu_${randomUUID()}`;
    assistant([{ type: "tool_use", id: ok, name: "Read", input: { file_path: "/private/secret.txt" } }]);
    out({ type: "user", parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: ok, content: "SECRET FILE CONTENT", is_error: false }] } });
    assistant([{ type: "tool_use", id: bad, name: "Bash", input: { command: "false" } }]);
    out({ type: "user", parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: bad, content: "exit 1", is_error: true }] } });
    total += 0.01;
    persist();
    result({ subtype: "success", is_error: false, result: `done: ${text.slice(0, 60)}`, terminal_reason: "completed" });
    return;
  }
  if (mode === "commands") {
    // As the real program says it (0.3.319, tried 2026-12-29): no exit code of its own; a failure begins its text with one, `grep` that found nothing is no failure and does not say 1.
    const said = (id, content, isError, reported) => out({ type: "user", parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] }, tool_use_result: reported });
    const ran = (id, command, content, isError, reported) => { assistant([{ type: "tool_use", id, name: "Bash", input: { command, description: "x" } }]); said(id, content, isError, reported); };
    const plain = (stdout, more = {}) => ({ stdout, stderr: "", interrupted: false, isImage: false, noOutputExpected: false, ...more });
    const notice = (id, status, summary, file = "") => out({ type: "system", subtype: "task_notification", task_id: `task-${id}`, tool_use_id: id, status, summary, output_file: file, uuid: randomUUID(), session_id: sessionId });
    ran("passed", "API_TOKEN=abc123 npm test", "ok\nPASSWORD=hunter2 done", false, plain("ok\nPASSWORD=hunter2 done"));
    ran("broke", "npm run lint", "Exit code 2\nsrc/a.ts: Exit code 9", true, "Error: Exit code 2\nsrc/a.ts: Exit code 9");
    ran("silent", "exit 7", "Exit code 7", true, "Error: Exit code 7");
    ran("nothing", "echo a | grep b", "(Bash completed with no output)", false, plain("", { returnCodeInterpretation: "No matches found" }));
    ran("refused", "sleep 600", "<tool_use_error>Blocked: sleep 600</tool_use_error>", true, "Error: Blocked: sleep 600");
    ran("denied", "npm test -- denied", "Permission to use Bash with command npm test -- denied has been denied.", true, "Error: Permission to use Bash");
    ran("hooked", "npm test -- hooked", "PreToolUse:Bash hook error: [hook.sh]: API_KEY=abc not this one", true, "Error: PreToolUse:Bash hook error");
    ran("aborted", "npm run aborted", "<error>Command was aborted before completion</error>", true, plain("", { interrupted: true }));
    ran("stopped", "npm run build", "The user doesn't want to proceed with this tool use. STOP what you are doing.", true, "User rejected tool use");
    ran("picture", "cat a.png", [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }], false, plain("data:image/png;base64,AAAA", { isImage: true }));
    ran("long", `cat > a.txt <<'END'\n${"x".repeat(20_000)}\nEND\nwc -c a.txt`, "cut by the program", false, plain(`first line\n${"长".repeat(9_000)}\nlast line`));
    // Longer still: what is reported stops somewhere, the whole is in a file.
    writeFileSync(`${process.cwd()}/huge.txt`, `first line\n${"长\n".repeat(30_000)}API_KEY=abc last line\n`);
    ran("huge", "npm run huge", "<persisted-output>", false, plain(`first line\n${"长\n".repeat(9_000)}`, { persistedOutputPath: `${process.cwd()}/huge.txt`, persistedOutputSize: 120_000 }));
    ran("lost", "npm run lost", "<persisted-output>", false, plain(`first line\n${"长\n".repeat(9_000)}`, { persistedOutputPath: `${process.cwd()}/none.txt`, persistedOutputSize: 120_000 }));
    // Of a failure it keeps the first 30,000 bytes, cuts the middle out of those, and says nowhere that there was more.
    const middle = (first, last, gone) => `Exit code 1\n${first}\n\n... [${gone} characters truncated] ...\n\n${last}`;
    ran("short-of-it", "npm run some", middle(`first line\n${"a".repeat(5_000)}\nAPI_KEY=se`, `cretsecret\nline 9\n${"b".repeat(5_000)}\n3 failed`, 500), true, "Error");
    ran("more-of-it", "npm run many", middle(`first line\n${"a".repeat(5_000)}`, `ne 7\n${"b".repeat(5_000)}\nline 31`, 20_011), true, "Error");
    // About 34,000 bytes, of which only the middle is Chinese; and about 20,000, whose end is there.
    ran("chinese-middle", "npm run mid", middle(`first line\n${"a\n".repeat(2_500)}`, `ne 7\n${"b\n".repeat(2_500)}at step195 (src/list.ts:295:17) e`, 8_000), true, "Error");
    ran("half-quoted", "npm run half", middle(`first line\n${"a\n".repeat(2_500)}`, `ne 7\n${"b\n".repeat(2_500)}PASSWORD="correct horse batt`, 8_000), true, "Error");
    ran("half-key", "npm run key", middle(`first line\n${"a\n".repeat(2_500)}`, `ne 7\n${"b\n".repeat(2_500)}key sk-proj-AbC`, 8_000), true, "Error");
    ran("with-ticks", "npm run ticks", middle(`first line\n${"✓ a\n".repeat(1_250)}`, `rt9\n${"✓ b\n".repeat(1_250)}Tests: 3 failed`, 5_000), true, "Error");
    ran("one-line", "npm run one", middle(`first line\n${"a ".repeat(2_500)}API_KEY=se`, "cretsecret".repeat(500), 500), true, "Error");
    ran("chinese", "npm run zh", `Exit code 1\n${"长".repeat(10_000)}`, true, "Error");
    // Two at once: the second waits for the first.
    assistant([{ type: "tool_use", id: "ahead", name: "Bash", input: { command: "sleep 3" } }, { type: "tool_use", id: "behind", name: "Bash", input: { command: "date" } }]);
    said("ahead", "", false, plain("")); said("behind", "now", false, plain("now"));
    // A notice may also come before the result of one that was only slow: that is not the end of it.
    assistant([{ type: "tool_use", id: "slow", name: "Bash", input: { command: "sleep 3" } }]); notice("slow", "completed", "x"); said("slow", "slept", false, plain("slept"));
    assistant([{ type: "tool_use", id: "wrong", name: "Bash", input: { cmd: "echo x" } }]); said("wrong", "<tool_use_error>InputValidationError</tool_use_error>", true, "InputValidationError");
    ran("served", "npm run dev", "Command running in background with ID: 1", false, plain("", { backgroundTaskId: "1" }));
    ran("left", "npm run watch", "Command running in background with ID: 3", false, plain("", { backgroundTaskId: "3" })); notice("left", "stopped", 'Background command "x" was stopped');
    // Over before it is said to be in the background; and the program writes a line of its own to the file.
    writeFileSync(`${process.cwd()}/early.output`, "one\ntwo\n[exited with code 0]\n");
    assistant([{ type: "tool_use", id: "early", name: "Bash", input: { command: "cd web && npm run quick" } }]); notice("early", "completed", 'Background command "x" completed (exit code 0)', `${process.cwd()}/early.output`);
    said("early", "one", false, plain("one", { backgroundTaskId: "4", timedOutAfterMs: 1000 }));
    ran("tested", "npm run all", "one\nCommand did not complete within its 120s timeout and was moved to the background", false, plain("one", { backgroundTaskId: "2", timedOutAfterMs: 120000 }));
    writeFileSync(`${process.cwd()}/tested.output`, "one\nAPI_KEY=abc two\n");
    notice("tested", "failed", 'Background command "exit code 3" failed with exit code 4', `${process.cwd()}/tested.output`);
    result({ subtype: "success", result: "Done.", terminal_reason: "completed" });
    return;
  }
  if (mode === "thinking") {
    // Like a real Turn with summarized thinking: readable thinking, an omitted (empty) block and a redacted one.
    // The cumulative thinking total grows by 40 per Turn and is reported per model, like the CLI's modelUsage.
    assistant([{ type: "thinking", thinking: "Plan: read the task first.", signature: "sig-private" }]);
    assistant([{ type: "text", text: "Reading the task" }]);
    assistant([{ type: "thinking", thinking: "", signature: "sig-omitted" }, { type: "redacted_thinking", data: "encrypted-private" }]);
    assistant([{ type: "tool_use", id: `toolu_${randomUUID()}`, name: "Read", input: { file_path: "/private/secret.txt" } }]);
    total += 0.01;
    persist();
    const thinkingTokens = Math.round(total * 100) * 40;
    answerBlock(`done: ${text.slice(0, 60)}`);
    result({ subtype: "success", is_error: false, result: `done: ${text.slice(0, 60)}`, terminal_reason: "completed",
      modelUsage: { "claude-fake-1": { inputTokens: 10, outputTokens: 5 + thinkingTokens, thinkingTokens, cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: total, contextWindow: 200000, maxOutputTokens: 32000 } } });
    return;
  }
  assistant([{ type: "text", text: "Reading the task" }]);
  assistant([{ type: "tool_use", id: `toolu_${randomUUID()}`, name: "Read", input: { file_path: "/private/secret.txt" } }]);
  // A subagent answers under its own model: its assistant messages carry the parent tool use and a different model ID.
  // FAKE_CLAUDE_SUBAGENT=same: the subagent answers under the very model of the main Turn (the real SDK case that was filtered out).
  if (process.env.FAKE_CLAUDE_SUBAGENT === "1" || process.env.FAKE_CLAUDE_SUBAGENT === "same")
    out({ type: "assistant", parent_tool_use_id: "toolu_subagent", uuid: randomUUID(), session_id: sessionId,
      message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: process.env.FAKE_CLAUDE_SUBAGENT === "same" ? "claude-fake-1" : "claude-haiku-fake-1", content: [{ type: "text", text: "child" }],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  total += 0.01;
  persist();
  answerBlock(`done: ${text.slice(0, 60)}`);
  result({ subtype: "success", is_error: false, result: `done: ${text.slice(0, 60)}`, terminal_reason: "completed" });
}

const lines = createInterface({ input: process.stdin });
lines.on("line", line => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const subtype = message.request?.subtype;
    const reply = response => out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
    if (subtype === "initialize") {
      if (process.env.FAKE_CLAUDE_LOG) appendFileSync(`${process.env.FAKE_CLAUDE_LOG}.init`, JSON.stringify({ pid: process.pid,
        skills: message.request.skills ?? null, appendSystemPrompt: message.request.appendSystemPrompt ?? null,
        systemPromptSnapshot: message.request.systemPromptSnapshot ?? null,
        systemPrompt: message.request.systemPrompt ?? null,
        forwardSubagentText: message.request.forwardSubagentText ?? null }) + "\n");
      reply({ commands: [], agents: [], output_style: "default", available_output_styles: [], account: {},
        models: [
          { value: "claude-fake-1", displayName: "Fake One", description: "fake", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
          { value: "fake-alias", resolvedModel: "claude-fake-2", displayName: "Fake Two", description: "fake", supportsEffort: false },
          { value: "not a model id!", displayName: "Bad", description: "rejected by the adapter" },
        ] });
      return;
    }
    reply({});
    if (subtype === "interrupt" && pending) {
      pending = null;
      result({ subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming", errors: [] });
    }
    return;
  }
  if (message.type === "user") turn(message);
});
// FAKE_CLAUDE_LINGER_MS keeps the process alive after stdin closes, like a CLI still flushing after its result or
// waiting on a tool shell. FAKE_CLAUDE_IGNORE_SIGTERM makes it ignore SIGTERM, so only SIGKILL stops it.
lines.on("close", () => setTimeout(() => process.exit(0), Number(process.env.FAKE_CLAUDE_LINGER_MS ?? 0)));
if (process.env.FAKE_CLAUDE_IGNORE_SIGTERM === "1") process.on("SIGTERM", () => undefined);

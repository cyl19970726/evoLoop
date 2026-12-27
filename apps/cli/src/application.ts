import { randomUUID } from "node:crypto";
import { describeRunActual } from "@evoloop/contracts/run-actual";
import { readFile, writeFile } from "node:fs/promises";
import { commandSchema, idSchema, migrateLegacyAuthConfig, type Command } from "@evoloop/contracts";
import { orchestrationCommandSchema } from "@evoloop/contracts/orchestration";
import { ApiClient, CliApiError } from "./client.js";
import { exportOriginal, readOriginal, readTaskContext, MaterialError } from "./materials.js";
import { ReceiptError, ReceiptStore, dispatchMutation, reconcileReceipt, retryReceipt, record, type VerifiedActor } from "./receipts.js";
import { prepareRequest, requestTypes, requestSchema, RequestInputError } from "./requests.js";
import { readManifest } from "./team-manifest.js";
import { squadWords } from "./squad-words.js";
import { projectHash, projectPlan, projectProblems, readProjectDirectory, type AppliedState } from "./project-manifest.js";
import { flowProblems, type FlowRevision, type FlowSpec } from "@evoloop/contracts/flow";
import { isManifestCommand, manifestCommandSchema } from "@evoloop/contracts/manifests";
import { ledSquads, type Team } from "@evoloop/contracts/team-spec";
import { inboxView, readLeg } from "./inbox.js";
import { sessionWorkPath } from "./session-work.js";
import { briefAcceptanceOverview, briefIndex, briefRelays, briefTaskWithRelays } from "./brief.js";
import { sessionStatus } from "./session-status.js";
import { preparePage, previewPage } from "./page.js";
import { IdentityFileError, finishKey, newKey, personAtTerminal } from "./identity-key.js";
import { allocationRelationsPath } from "./allocation-relations.js";
import { fixedHash, materialAsset, materialBody, materialCatalog, materialHandoff, materialRunInput } from "./lightweight-materials.js";
import { prepareSession } from "./session-preparation.js";
import { MachineCommandError, machineCommand } from "./machine.js";
import { MessageBodyError, parseSessionTarget, readMessageBody } from "./message-send.js";
import { directInputOutcome, missingForInsert, queuedMessageOutcome } from "./session-input.js";
import { numbersHelp, numbersPath, numbersValueOptions } from "./numbers.js";
import { GroupSendError, GroupUsageError, groupCommand, groupHelp, groupSwitches, groupValueOptions } from "./group-harness.js";
import { FileGroupSendJournal, runGroupSendCommand } from "./group-send.js";
import { seatCommand, seatHelp } from "./seats.js";

type Environment = Record<string, string | undefined>;
interface IO { stdout(text: string): void; stderr(text: string): void; stdin?(): AsyncIterable<Uint8Array> }
class UsageError extends Error { readonly code = "INVALID_INPUT"; }
interface Args { words: string[]; options: Map<string, string | true> }
const values = new Set(["hub", "actor", "code", "workspace-root", "project", "revision", "limit", "cursor", "turn-cursor", "messages-cursor", "source", "turn-id", "after", "wait-ms", "out", "file", "title", "width", "theme", "height", "expires-days", "id", "receipt", "attempt", "task", "state", "phase", "signal", "waiting-on-kind", "waiting-on-id", "stage", "knowledge", "loop", "search", "membership", "importance", "role", "session", "discussion", "message", "kind", "status", "hash", "asset-hash", "model", "effort", "color", "mark", "reason", "evidence-ref", "operation", "provider", "project-skills", "personal", "builtin", "add", "remove", "context-task", "context-revision", "reply-to", "message-id","mode","content","input", "wait", "from", "to", "category", "team-version", "task-version", "version", "condition", "create-operation", "name", "before", "seq", "expected", "seat", "when", "for-message", "day", ...groupValueOptions, ...numbersValueOptions]);
const longPollTimeout = (configured: number, waitMs: number) => Math.max(configured, Math.min(300_000, waitMs + 5_000));
const switches = ["yes", "finish", "local-only", "help", "history", "graph", "events", "revisions", "result", "trace", "occurrences", "dispatch", "dispatches", "direct-list", "reviews", "handoffs", "bindings", "route", "hosts", "attempts", "recovery", "inputs", "observation", "documents", "closed", "brief", "due", "stdin", "confirm-review-as-management", "settings-only", "until-done", ...groupSwitches];
function uuid(value: string | undefined, label: string): string {
  if (!idSchema.safeParse(value).success) throw new UsageError(`${label} must be a UUID.`);
  return value!;
}
function parse(args: string[]): Args {
  const words: string[] = [], options = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const argument = args[i]!;
    if (!argument.startsWith("--")) { if (argument.startsWith("-")) throw new UsageError(`Unknown option ${argument}.`); words.push(argument); continue; }
    const key = argument.slice(2);
    if (options.has(key)) throw new UsageError(`Duplicate --${key}.`);
    if (switches.includes(key)) options.set(key, true);
    else if (values.has(key)) {
      const next = args[++i];
      if (!next || next.startsWith("--")) throw new UsageError(`--${key} requires a value.`);
      options.set(key, next);
    } else throw new UsageError(`Unknown option --${key}.`);
  }
  return { words, options };
}
function option(args: Args, key: string): string | undefined { const value = args.options.get(key); return typeof value === "string" ? value : undefined; }
function check(args: Args, count: number, allowed: string[] = []): void {
  if (args.words.length !== count) throw new UsageError("Unexpected or missing arguments; use help.");
  for (const key of args.options.keys()) if (!allowed.includes(key)) throw new UsageError(`--${key} does not apply to this command.`);
}
function mode(args: Args, names: string[]): string | undefined {
  const selected = names.filter(key => args.options.has(key));
  if (selected.length > 1) throw new UsageError(`Choose one of ${names.map(key => `--${key}`).join(", ")}.`);
  return selected[0];
}
const readModes = ["events", "history", "revisions", "result", "trace", "occurrences", "dispatch", "dispatches", "direct-list", "reviews", "handoffs", "bindings", "route", "hosts", "attempts", "recovery", "inputs", "observation"];
const documentListKinds = ["task", "issue", "spec", "discussion", "report", "organization_review", "brief", "daily_report", "delivery_report", "other_report", "unkinded"];
const listPaths: Record<string, string> = { tasks: "tasks", documents: "documents", goals: "goals", stages: "stages", discussions: "discussions", roles: "roles", domains: "domains", "role-templates": "role-templates",
  schedules: "schedules", "resident-queues": "resident-queues", evaluations: "evaluations", knowledge: "knowledge/pages", candidates: "knowledge/candidates", runs: "runtime/runs", sessions: "runtime/sessions", impacts: "impacts" };
const orchestrationLists: Record<string, string> = { loops: "loops", inbox: "inbox", dispatches: "dispatches" };
const reads: Record<string, { path: string; modes: string[]; list?: boolean }> = {
  goal: { path: "goals", modes: ["revisions"] }, stage: { path: "stages", modes: ["revisions", "reviews"] },
  discussion: { path: "discussions", modes: ["events"] }, role: { path: "roles", modes: ["revisions", "reviews", "handoffs", "bindings", "hosts", "direct-list"], list: true },
  "resident-queue": { path: "resident-queues", modes: ["attempts"] },
  domain: { path: "domains", modes: ["revisions", "route"] }, host: { path: "hosts", modes: ["revisions"] },
  schedule: { path: "schedules", modes: ["revisions", "occurrences", "dispatch", "dispatches"], list: true }, run: { path: "runtime/runs", modes: ["events", "result", "trace"] },
  session: { path: "runtime/sessions", modes: ["events", "history", "recovery", "inputs", "observation"], list: true },
  "native-input": { path: "session-inputs", modes: [] }, git: { path: "references/git", modes: [] }, references: { path: "references/tasks", modes: [] },
};
const orchestrationReads: Record<string, { path: string; modes: string[] }> = {
  loop: { path: "loops", modes: ["events"] }, inbox: { path: "inbox", modes: [] },
  dispatch: { path: "dispatches", modes: [] }, submission: { path: "submissions", modes: [] },
  policy: { path: "policies", modes: [] }, binding: { path: "bindings", modes: [] },
  study: { path: "study-declarations", modes: [] },
};
const allCommandSchemas = [...commandSchema.options, ...manifestCommandSchema.options, ...orchestrationCommandSchema.options];
const help = {
  name: "evoLoop Agent CLI", output: "JSON stdout, diagnostic JSON stderr; no automatic POST retries",
  commands: ["id", "identity migrate --input LEGACY_JSON [--out NEW_JSON --confirm-review-as-management] (converts read/write/review; prints a before/after table and refuses legacy review without explicit confirmation)", "identity key --file AUTH_JSON --actor ACTOR [--finish] (a person runs it in their own terminal: a new key goes to the clipboard, the file gets its fingerprint alone; --finish drops the old keys)", "session", "project UUID", `list ${[...Object.keys(listPaths), ...Object.keys(orchestrationLists)].join("|")} --project UUID [--loop UUID for inbox/dispatches] [--limit 1..100] [--cursor CURSOR]`,
    "list documents --project UUID [--kind brief|organization_review|daily_report|delivery_report|other_report|unkinded|task|spec|discussion|issue|report] [--status draft|published|archived|active] [--search TITLE_TEXT] [--limit 1..100 --cursor OPAQUE_CURSOR] (read only; newest current revision first, daily_report: latest day first)",
    "list discussions --project UUID [--kind allocation|direction|task_collaboration] [--limit 1..100 --cursor UUID] (read only)",
    "capability show --project UUID (--role UUID | --session UUID | --task UUID) [--task UUID] (what the Role or Session was seen to do, what it could not, what the work needs and the ways out)",
    "capability try [edit-code,run-commands,see-images,open-pages,ask-in-turn] --project UUID (--role UUID | --session UUID) [--task UUID] [--operation UUID] [--until-done] (project management; really tries on the engine, outside every Session, and spends its quota; without a list: what the Role and Task need; always possible again)",
    "capability history --project UUID [--role UUID] [--limit 1..100] | capability trial TRIAL_UUID --project UUID (every trial with its results, newest first; nothing is overwritten)",
    "goal map --project UUID [--time-zone IANA_NAME] (read only: goals, stages and where every Task stands, as the server sends it)",
    "allocations --project UUID (--role UUID | --session owned:UUID|external:UUID | --discussion UUID) [--limit 1..50 --cursor OPAQUE] (read only; does not assign a Task or Session)",
    "work list --project UUID [--limit 1..50 --cursor CURSOR --search TEXT --membership current|historical|unclassified|all]",
    "work snapshot|history|messages OWNED_OR_EXTERNAL_KEY --project UUID [--limit 1..50 --cursor CURSOR for history/messages]",
    "work status OWNED_OR_EXTERNAL_KEY --project UUID [--message UUID] (read only; separate PG, runtime connection, native Turn and message facts)",
    "work manual-stop-preview MESSAGE_UUID --project UUID (reviewer read of exact original native Turn and Items; no state change)",
    "work timeline KEY --project UUID [--source both|native|messages --limit 1..50 --cursor NATIVE_CURSOR --messages-cursor MESSAGES_CURSOR] [--turn-id TURN_ID (only that Turn, from its native record; give it again with --cursor)]",
    "work item KEY ITEM_ID --project UUID --turn-id TURN_ID (selected public message or authorized tool detail)",
    "work updates KEY --project UUID [--after LIVE_CURSOR] [--wait-ms 0..10000] (default 0; follow resetRequired)",
    "work changes [OWNED_OR_EXTERNAL_KEY] --project UUID --cursor CURSOR [--limit 1..100]",
    "work send OWNED_OR_EXTERNAL_KEY --project UUID (--file BODY.txt | --stdin) [--context-task UUID --context-revision UUID] [--reply-to UUID] [--operation UUID] [--message-id UUID] (UTF-8 text; exact server readback required)",
    "work leader --project UUID [--documents] [--closed] [--brief] [--limit 1..100 --cursor CURSOR] (--brief: tasks view only; arranging fields per Task, about a tenth of the bytes)",
    "work task TASK_UUID --project UUID [--brief] (one Task's current stage, timing and responsibility; --brief adds its current acceptance arrangements and drops the timing history)",
    "work acceptance --project UUID [--brief] [--limit 1..100 --cursor CURSOR] (Leader stage and persisted Session capacity)",
    "work acceptance TASK_UUID --project UUID [--brief] (exact acceptance arrangements and dispatch outcomes; --brief drops the long prose)",
    "work acceptance mine --project UUID (the caller's pending acceptance: human relays in items; deliveries it is the declared consumer of and has not signed, with precondition readiness, in direct)",
    "work acceptance read RELAY_UUID --project UUID --task TASK_UUID --file BODY.json (named human records reading an arrangement)",
    "work acceptance observe RELAY_UUID --project UUID --task TASK_UUID --file BODY.json (recipient links their existing observation)",
    "work squads --day YYYY-MM-DD --project UUID (one day in each squad, by the project's own time zone: what got done, what failed and how often, what stands still now and with whom, what was raised to the Leader and why, how many notices stayed with the squad's leader; read only)",
    "work live-use --project UUID [--due] (used Tasks handed over and waiting for a good record of real use, earliest agreed date first; --due: only those whose date has come)",
    "work retirement SESSION_UUID --project UUID (temporary Session blockers, decision and archive readback)",
    "request acceptance.queue.change --project UUID --id DELIVERY_UUID --file BODY.json (move a waiting acceptance to the front or withdraw it)",
    "request acceptance.assign --project UUID --id TASK_UUID --file BODY.json (persist one exact Delivery/recipient handoff)",
    "request session.retirement.approve --project UUID --id SESSION_UUID --file BODY.json (approve a temporary instance's exact close operation)",
    "work connectors --project UUID [--limit 1..50 --cursor UUID]; work connector BINDING_UUID --project UUID; work connector-deliveries BINDING_UUID --project UUID [--limit 1..50]; work connector-delivery BINDING_UUID DELIVERY_ID --project UUID; work connector-operation OPERATION_UUID --project UUID (saved route, deliveries and original write receipt)",
    "work attention --project UUID [--task TASK_UUID --state open|resolved --phase PHASE --signal SIGNAL --waiting-on-kind KIND --waiting-on-id ID --limit 1..100 --cursor CURSOR]",
    "work attention task TASK_UUID --project UUID (follow-up and Task attention history)",
    "work attention item ITEM_UUID --project UUID (one attention item and its events)",
    "work attention thresholds --project UUID [--stage STAGE_UUID --phase PHASE]",
    ...groupHelp,
    ...numbersHelp,
    "staffing check --project UUID (分工检查: the team in two layers, trial Roles past their review date, whether the last added business Session has an accepted delivery, ready Sessions idle for days, and why a new business Session would be refused now)",
    "work board --project UUID [--brief] (every Session's current work, line, health; ready Tasks in no line; what waits for the Leader; --brief: arranging fields only, at most 6 KB, what the Leader reads each round)",
    "work events --project UUID [--after SEQ --limit 1..500 --wait 0..30 | --from ISO --to ISO] [--category notice|task|message|acceptance] (scheduling events by sequence; --wait long-polls for the next one; resetRequired:true means read work board again; the browser stream is GET /api/projects/UUID/work-board/stream)",
    "work metrics --project UUID [--from ISO --to ISO] (task and message queue waits, recovery gate blocking, Session idle with work waiting, notice intake time; window at most 30 days)",
    "work leader changes --project UUID [--cursor CURSOR --limit 1..100] (monotonic Task/Document change feed)",
    "work leader notices --project UUID [--task TASK_UUID --cursor CURSOR --limit 1..100] (durable result notices and dispatch status)",
    "request leader.notice.recover --project UUID --id BLOCKED_PACKET_UUID --file BODY.json --receipt LOCAL_UUID (body {\"reason\":...}: recover a notice packet that stopped behind a closed recovery gate, after the Session itself was recovered; its items return to the next packet. A notice from before packets keeps the old body: BLOCKED_NOTICE_UUID with expectedOperationId, newNoticeId, newMessageId, newOperationId, reason)",
    ...seatHelp,
    "session prepare --file PRIVATE_JSON (prepare or reuse one authorized owned Session; never assigns a Task)",
    "session input send OWNED_SESSION_UUID --project UUID --mode insert|queue (--content TEXT | --file TEXT_FILE) [--input UUID --operation UUID] [--context-task UUID --context-revision UUID] (insert: into the running Turn, or open one when idle; queue: ordinary message handled after the current Turn; a missing grant is named)",
    "session input show OWNED_SESSION_UUID INPUT_UUID --project UUID (read only: read back one input by its ID: inserted, started, queued, queued after a Turn change, refused or unknown)",
    "session input reconcile OWNED_SESSION_UUID INPUT_UUID --project UUID (explicit: look for the original input once in the bounded native history; never sends the text again)",
    "session profile show SESSION_UUID --project UUID (configured target, last confirmed profile and recovery state)",
    "session profile set SESSION_UUID --project UUID [--model SLUG] --effort LEVEL --reason TEXT --evidence-ref REF [--operation UUID] (save next-Turn target)",
    "session identity show owned:UUID|external:UUID --project UUID",
    "session identity set owned:UUID|external:UUID --project UUID --color TOKEN --mark TOKEN --reason TEXT [--operation UUID] (read current version, save and read back)",
    "models --project UUID (read authorized, currently available App Server models before session prepare)",
    "role|team plan FILE.yml (offline validation, proposed command and SHA-256, no writes)",
    "role|team apply FILE.yml --project UUID --hash SHA256 [--operation UUID] (Role proposal/revision or directed Team rules)",
    "role apply FILE.yml --project UUID --hash SHA256 [--settings-only] (also applies the file's skills, can, runtime and needs as role.settings.configure; --settings-only skips the Role text)",
    "role settings --project UUID (current skills, can, runtime and needs of every Role that has them)",
    "project plan DIR --project UUID [--create-operation UUID] (role, team and flow files checked against each other and the project; one diff and one SHA-256; no writes)",
    "project apply DIR --project UUID --hash SHA256 [--create-operation UUID] (Roles and their settings, then the team, then flows; stops at the first refusal)",
    "team show --project UUID (current revision and exact names)",
    "flow plan FILE.yml [--project UUID] (offline validation, flow.configure and SHA-256; with --project also reads team and flows and lists unknown or unbound members and claimed task kinds; no writes)",
    "flow apply FILE.yml --project UUID --hash SHA256 [--operation UUID] (one revision of one named Flow)",
    "flow show --project UUID (latest revision of every Flow name)",
    "work assign TASK_UUID --to NAME --task-version N --team-version N --reason TEXT [--operation UUID] --project UUID",
    "work inbox [--limit N --cursor CURSOR] | work handoffs TASK_UUID [--limit N --cursor CURSOR] --project UUID (inbox: everything waiting for this identity: handoffs in items, decision requests in decisionRequests, deliveries it is to use in deliveriesToUse, human acceptance arrangements in acceptanceRelays, real uses due for this identity in liveUses; a leg that could not be read says state unread)",
    "work handoff approve|send-back TASK_UUID --version N --reason TEXT [--condition N (required for send-back)] [--operation UUID] --project UUID",
    "work handoff accept|return|submit|release TASK_UUID --version N --reason TEXT [--operation UUID] --project UUID",
    "role runtime show ROLE_UUID --project UUID (bound runtime and the skills the Role has now, read live)",
    "role runtime set ROLE_UUID --project UUID [--provider codex|claude] [--project-skills on|off] [--personal on|off] [--builtin on|off] [--add NAMES|none] [--remove NAMES|none] --reason TEXT [--operation UUID] (binds the runtime once; afterwards only skills change; reads back)",
    "work message MESSAGE_UUID --project UUID; work profile KEY|assignment TASK_UUID --project UUID [--history --limit 1..50 --cursor VERSION]",
    "task UUID --project UUID [--revision UUID | --history]",
    "origin TASK_UUID --project UUID [(--message MESSAGE_UUID | --session SESSION_UUID) --reason TEXT] (the group that raised a task, its earlier records and notices; with --message or --session, set it afterwards; a task created with command run --for-message MESSAGE_UUID records it at once)", "context TASK_UUID --project UUID [--revision UUID] (current todo includes observed planning pointers; use original for exact source bytes)",
    "materials TASK_UUID --project UUID --revision UUID (bounded fixed Task and sealed basis catalog)",
    "handoff RUN_UUID --project UUID --hash SHA256 (verified v2 goal, full acceptance, changes and fixed material catalog)",
    "run-input RUN_UUID --project UUID --hash SHA256 [--cursor BYTE --limit 1..8192 | --out NEW_FILE] (exact reserved Run instruction, including queue answers)",
    "body DOCUMENT_UUID --project UUID --revision UUID --hash SHA256 [--cursor BYTE --limit 1..8192] (fixed UTF-8 page)",
    "asset DOCUMENT_UUID --project UUID --revision UUID --hash DOCUMENT_SHA256 --id BLOB_UUID --asset-hash SHA256 [--out NEW_FILE] (one fixed resource)",
    "document UUID --project UUID [--revision UUID]", "original DOCUMENT_UUID --project UUID --revision UUID [--out NEW_DIRECTORY]",
    "evaluation UUID --project UUID [--revision UUID]", "evaluation-source TASK_UUID --project UUID",
    "evaluation-packet EVALUATION_UUID --project UUID --revision UUID --attempt UUID",
    "knowledge UUID --project UUID [--revision UUID | --history | --graph]", "candidate UUID --project UUID", "operation UUID --project UUID",
    `read ${[...Object.keys(reads), ...Object.keys(orchestrationReads)].join("|")} UUID --project UUID [${readModes.map(name => `--${name}`).join(" | ")}] [--cursor ITEM_CURSOR --turn-cursor TURN_CURSOR for run --trace]`,
    "read schedule UUID --project UUID (--dispatch | --dispatches [--limit 1..100 --cursor CURSOR]); read role UUID --project UUID --direct-list",
    "machine join --hub URL --code CODE --workspace-root DIR[,DIR] [--yes] | machine status | machine leave [--local-only] (this machine and a Hub; no coordinator token; roots are confirmed once)",
    "page preview FILE.html [--out SHOT.png --width 240..1600 --theme light|dark] (local only: a headless Chrome renders the page under the same policy as the page origin; returns content height, console output, missing images and what could not be bundled; the agent is the only reader)",
    "page publish FILE.html --project UUID --session OWNED_SESSION_UUID --title TEXT [--height PX --width PX --expires-days 1..30, default 7] (bundles local images, stores the page in the instance and adds an \"it drew this\" entry to the Session's timeline; at most 512 KB; no network, no forms, no iframes; use the variables --bg --fg --muted --accent --border --surface --good --warn --bad so it follows light/dark; see docs/development/agent-cli.md)",
    "command types", "command schema TYPE", "command run JSON_FILE", "command JSON_FILE (legacy)", "request types", "request schema NAME",
    "request schema reference.task-decide (reviewed Run: kind=run, referenceId=Run ID, revision=source TaskRevision ID, contentHash=Run inputHash; read run ID --trace for native evidence)",
    "request NAME --project UUID --file JSON_FILE [--id UUID] [--receipt UUID for endpoints without server operation IDs]",
    "drain status|history (instance-wide: state, who/when/why, queued work and what is still in flight)", "drain start|release --reason TEXT (instance maintainers only; start stops NEW Runs and message Turns from beginning while everything is still saved and queued and work in flight finishes; release lets queued work continue in order)", "receipts list", "receipts show UUID", "receipts reconcile UUID", "receipts retry UUID (explicit same-ID transactional command replay after readback; never seal/external dispatch)", "get /api/... (legacy read-only)"],
  readModes: reads,
  environment: { EVOLOOP_API_URL: "coordinator HTTP(S) origin, default http://127.0.0.1:4318", EVOLOOP_TOKEN: "private bearer credential",
    EVOLOOP_PROJECT: "optional default project UUID", EVOLOOP_STATE_DIR: "private local receipt directory", EVOLOOP_TIMEOUT_MS: "request+body deadline, default 15000; max 300000" },
  exitCodes: { "0": "confirmed response", "1": "service rejection or unavailable read", "2": "invalid local input", "3": "mutation result unknown; reconcile original receipt", "4": "partial fixed context" },
  invariants: ["Missing operations do not prove noncommit", "Fixed originals are not replaced by summaries/newer revisions", "CLI and human workbench share service authorization and business rules",
    "Run completion, delivery, actual use and Task closure are distinct"],
};

async function dispatch(args: Args, env: Environment, io: IO): Promise<unknown> {
  const action = args.words[0];
  if (!action || action === "help" || args.options.has("help")) return help;
  if (action === "id") { check(args, 1); return { id: randomUUID() }; }
  if (action === "machine") {
    // Local to this machine and the Hub: no coordinator token. join/leave/status read and write only the machine's own private credentials.
    return machineCommand(args.words.slice(1), args.options, env, io);
  }
  if (action === "page" && args.words[1] === "preview") {
    // Local only: renders the file in a headless Chrome and tells the agent what it saw. Nothing is uploaded or stored.
    check(args, 3, ["out", "width", "theme"]);
    const width = Number(option(args, "width") ?? 720), theme = option(args, "theme") ?? "light";
    if (!Number.isInteger(width) || width < 240 || width > 1600) throw new UsageError("--width must be 240..1600.");
    if (theme !== "light" && theme !== "dark") throw new UsageError("--theme must be light or dark.");
    try {
      const out = option(args, "out");
      return await previewPage(await preparePage(args.words[2]!), { ...(out ? { out } : {}), width, theme, env });
    } catch (error) { throw new UsageError(error instanceof Error ? error.message : "Cannot preview the page."); }
  }
  if (action === "identity" && args.words[1] === "key") {
    check(args, 2, ["file", "actor", "finish"]);
    const file = option(args, "file"), actor = option(args, "actor");
    if (!file || !actor) throw new UsageError("identity key requires --file AUTH_JSON and --actor ACTOR.");
    return await (args.options.has("finish") ? finishKey : newKey)(file, actor, personAtTerminal());
  }
  if (action === "identity" && args.words[1] === "migrate") {
    check(args, 2, ["input", "out", "confirm-review-as-management"]);
    const input = option(args, "input");
    if (!input) throw new UsageError("identity migrate requires --input LEGACY_JSON.");
    let migration;
    try {
      migration = migrateLegacyAuthConfig(JSON.parse(await readFile(input, "utf8")), {
        confirmReviewAsManagement: args.options.has("confirm-review-as-management"),
      });
    } catch (error) {
      throw new IdentityFileError(error instanceof Error ? error.message : "Invalid legacy identity file.");
    }
    const out = option(args, "out");
    if (out) await writeFile(out, `${JSON.stringify(migration.config, null, 2)}\n`, { mode: 0o600 });
    return { output: out ?? null, changes: migration.changes, config: out ? undefined : migration.config };
  }
  const project = () => uuid(option(args, "project") ?? env.EVOLOOP_PROJECT, "Project");
  const revision = () => option(args, "revision") ? uuid(option(args, "revision"), "Revision") : undefined;
  const store = new ReceiptStore(env.EVOLOOP_STATE_DIR);
  if (action === "command" && args.words[1] === "types") { check(args, 2); return { types: allCommandSchemas.map(schema => schema.shape.type.value) }; }
  if (action === "command" && args.words[1] === "schema") {
    check(args, 3);
    const schema = allCommandSchemas.find(schema => schema.shape.type.value === args.words[2]);
    if (!schema) throw new UsageError("Unknown command type; use command types.");
    return schema.toJSONSchema();
  }
  if (action === "request" && args.words[1] === "types") { check(args, 2); return { requests: requestTypes() }; }
  if (action === "request" && args.words[1] === "schema") { check(args, 3); return requestSchema(args.words[2]!); }
  if (action === "receipts" && !["reconcile", "retry"].includes(args.words[1] ?? "")) {
    if (args.words[1] === "list") { check(args, 2); return { items: await store.list() }; }
    if (args.words[1] === "show") { check(args, 3); return store.get(uuid(args.words[2], "Receipt")); }
    throw new UsageError("Use receipts list, show UUID, reconcile UUID, or retry UUID.");
  }
  if ((action === "team" || action === "role") && args.words[1] === "plan") {
    check(args, 3);
    const { hash, intent, settingsIntent } = await readManifest(args.words[2]!, action);
    const squads = action === "team" ? squadWords((intent as { spec: Team }).spec) : [];
    return { status: "preview", hash, intent, ...(squads.length ? { squads } : {}), ...(settingsIntent ? { settingsIntent } : {}) };
  }
  if (action === "flow" && args.words[1] === "plan" && !option(args, "project")) {
    check(args, 3, ["project"]);
    const { hash, intent } = await readManifest(args.words[2]!, "flow");
    return { status: "preview", hash, intent, references: "unchecked" };
  }
  if (!env.EVOLOOP_TOKEN) throw new UsageError("Set EVOLOOP_TOKEN using a private environment; do not pass it as a command argument.");
  const timeoutMs = Number(env.EVOLOOP_TIMEOUT_MS ?? 15000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new UsageError("EVOLOOP_TIMEOUT_MS must be 1..300000.");
  const apiUrl = env.EVOLOOP_API_URL || "http://127.0.0.1:4318", token = env.EVOLOOP_TOKEN;
  let client: ApiClient;
  // A group assistant says which Session it runs in (its Codex thread, or the evoLoop Session the Claude adapter gives its commands): several
  // group assistants may share one identity, and the server records a message's sender and a created task's group from it.
  const uuidValue = (value: string | undefined) => value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim()) ? value.trim() : null;
  const callerHeaders: Record<string, string> = {};
  const thread = uuidValue(env.CODEX_THREAD_ID), ownSession = uuidValue(env.EVOLOOP_SESSION_ID);
  if (thread) callerHeaders["x-evoloop-caller-thread"] = thread;
  else if (ownSession) callerHeaders["x-evoloop-caller-session"] = ownSession;
  try { client = new ApiClient({ apiUrl, token, timeoutMs, headers: callerHeaders }); }
  catch { throw new UsageError("EVOLOOP_API_URL must be an HTTP(S) origin without credentials, path, query or fragment."); }
  const origin = new URL(apiUrl).origin;
  const verifiedActor = async (): Promise<VerifiedActor> => {
    const session = record(await client.get("/api/session")), principal = record(session?.principal);
    if (!principal || typeof principal.actorId !== "string" || !Array.isArray(principal.projectIds) || principal.projectIds.some(value => typeof value !== "string"))
      throw new ReceiptError("INVALID_SESSION", "Cannot bind intent to a server-verified identity.");
    return { actorId: principal.actorId, projectIds: principal.projectIds as string[] };
  };
  const issue = async (command: Command) => {
    const { operationId, projectId } = command;
    return dispatchMutation(client, store, origin, token, { id: operationId, operationId, projectId,
      kind: command.type, path: "/api/commands", body: command, confirmation: "command",
      recovery: { kind: "core", path: `/api/projects/${projectId}/operations/${operationId}` } },
      value => io.stderr(JSON.stringify(value) + "\n"), await verifiedActor());
  };
  const operation = () => uuid(option(args, "operation") ?? randomUUID(), "Operation");
  if (action === "page" && args.words[1] === "publish") {
    // Bundles local images, previews to measure the content height, then stores the page and adds "it drew this" to the Session's timeline.
    check(args, 3, ["project", "session", "title", "height", "width", "expires-days"]);
    const title = option(args, "title"), sessionId = uuid(option(args, "session"), "Session");
    if (!title) throw new UsageError("page publish requires --title TEXT.");
    const prepared = await preparePage(args.words[2]!);
    if (prepared.problems.length) throw new UsageError(`页面不能发布：${prepared.problems.join("；")}`);
    let height = option(args, "height") ? Number(option(args, "height")) : NaN;
    if (!Number.isInteger(height) || height < 1) {
      try { height = (await previewPage(prepared, { width: Number(option(args, "width") ?? 720), theme: "light", env })).contentHeight; }
      catch (error) { throw new UsageError(`${error instanceof Error ? error.message : "预览失败"}；也可以用 --height N 直接给出内容高度。`); }
    }
    const days = option(args, "expires-days") === undefined ? undefined : Number(option(args, "expires-days"));
    if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 30)) throw new UsageError("--expires-days must be a whole number from 1 to 30.");
    const receipt = await client.post(`/api/projects/${project()}/sessions/${sessionId}/pages`, { title, html: prepared.html, height, ...(days === undefined ? {} : { expiresInDays: days }) });
    return { ...(record(receipt) ?? {}), bundledAssets: prepared.bundled, unbundled: prepared.missing };
  }
  if ((action === "team" || action === "role") && args.words[1] === "apply") {
    check(args, 3, ["project", "operation", "hash", ...(action === "role" ? ["settings-only", "create-operation"] : [])]);
    const manifest = await readManifest(args.words[2]!, action);
    if (manifest.projectId !== project() || option(args, "hash") !== manifest.hash)
      throw new UsageError("Project or preview hash mismatch. Review the current file with plan first.");
    const settingsOnly = args.options.get("settings-only") === true;
    if (settingsOnly && !manifest.settingsCommand) throw new UsageError("This role.yml has no skills, can, runtime or needs to apply.");
    // The Role's text first (a new Role must exist before its settings), then its settings under their own operation.
    const origin = option(args, "create-operation");
    const role = settingsOnly ? undefined : await issue(manifest.command(operation(),
      origin ? { projectCreateOperationId: uuid(origin, "Operation") } : {}));
    if (!manifest.settingsCommand) return role;
    const settings = await issue(manifest.settingsCommand(randomUUID()));
    return role === undefined ? settings : { role, settings };
  }
  if (action === "project" && (args.words[1] === "plan" || args.words[1] === "apply")) {
    const applying = args.words[1] === "apply";
    check(args, 3, ["project", "create-operation", ...(applying ? ["hash"] : [])]);
    const dir = await readProjectDirectory(args.words[2]!);
    if (dir.projectId !== project()) throw new UsageError("Project mismatch. The directory names another project.");
    const roles: AppliedState["roles"] = [];
    for (let cursor: string | undefined, page = 0; page < 20; page++) {
      const result = record(await client.get(`/api/projects/${project()}/roles?limit=100${cursor ? `&cursor=${cursor}` : ""}`));
      roles.push(...(Array.isArray(result?.items) ? result.items as AppliedState["roles"] : []));
      cursor = typeof result?.nextCursor === "string" ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    const list = (value: unknown) => { const r = record(value); return Array.isArray(r?.items) ? r.items : []; };
    const teamRead = record(await client.get(`/api/projects/${project()}/team`));
    const applied: AppliedState = { roles, roleSettings: list(await client.get(`/api/projects/${project()}/role-settings`)) as AppliedState["roleSettings"],
      team: teamRead && typeof teamRead.version === "number" ? { version: teamRead.version, spec: (teamRead.spec ?? null) as Team | null } : null,
      flows: list(await client.get(`/api/projects/${project()}/flows`)) as AppliedState["flows"] };
    const problems = projectProblems(dir.files, applied);
    if (problems.length) throw new RequestInputError("The project directory does not hold together: " + problems.map(p => `${p.path} ${p.code} ${p.message}`).join("; "));
    const createOperation = option(args, "create-operation");
    const plan = projectPlan(dir.files, applied, createOperation ? { createOperationId: uuid(createOperation, "Operation") } : {});
    const hash = projectHash(dir.files, applied);
    const team = (dir.files.find(f => f.kind === "team")?.manifest.intent as { spec: Team } | undefined)?.spec;
    const packets = ledSquads(team).length ? record(await client.get(`/api/projects/${project()}/work-management/notices?limit=1`))?.packets === true : undefined;
    const squads = squadWords(team, packets);
    if (!applying) return { status: "preview", hash, changes: plan.changes, ...(squads.length ? { squads } : {}), steps: plan.steps.map(s => `${s.label} ${s.path}`) };
    if (option(args, "hash") !== hash) throw new UsageError("The directory or the project changed since the plan. Run project plan again.");
    const applied_: Array<{ step: string; result: unknown }> = [];
    for (const step of plan.steps) {
      try { applied_.push({ step: `${step.label} ${step.path}`, result: await issue(step.command(randomUUID())) }); }
      catch (error) {
        if (!(error instanceof ReceiptError)) throw error;
        throw new ReceiptError("PROJECT_APPLY_STOPPED", `Stopped at ${step.label} ${step.path} after ${applied_.length} applied step(s). ` +
          "Fix what it names (a Role awaiting decision, a missing Session or Task), then plan and apply again.",
          { applied: applied_.map(a => a.step), rejection: error.data });
      }
    }
    return { status: "applied", applied: applied_ };
  }
  if (action === "role" && args.words[1] === "settings") {
    check(args, 2, ["project"]);
    return client.get(`/api/projects/${project()}/role-settings`);
  }
  if (action === "flow" && args.words[1] === "plan") {
    check(args, 3, ["project"]);
    const manifest = await readManifest(args.words[2]!, "flow");
    if (manifest.projectId !== project()) throw new UsageError("Project mismatch. The file names another project.");
    const intent = manifest.intent as { name: string; spec: FlowSpec };
    const team = record(await client.get(`/api/projects/${project()}/team`));
    const flows = record(await client.get(`/api/projects/${project()}/flows`));
    const problems = flowProblems(intent.name, intent.spec, (record(team?.spec) as Team | undefined) ?? null,
      Array.isArray(flows?.items) ? flows.items as FlowRevision[] : []);
    if (problems.length) throw new RequestInputError("Flow references are invalid: " + problems.map(p => `${p.path}: ${p.message}`).join("; "));
    return { status: "preview", hash: manifest.hash, intent: manifest.intent, references: "checked", teamVersion: team?.version ?? null };
  }
  if ((action === "flow") && args.words[1] === "apply") {
    check(args, 3, ["project", "operation", "hash"]);
    const manifest = await readManifest(args.words[2]!, "flow");
    if (manifest.projectId !== project() || option(args, "hash") !== manifest.hash)
      throw new UsageError("Project or preview hash mismatch. Review the current file with plan first.");
    return issue(manifest.command(operation()));
  }
  if (action === "flow" && args.words[1] === "show") {
    check(args, 2, ["project"]);
    return client.get(`/api/projects/${project()}/flows`);
  }
  if (action === "team" && args.words[1] === "show") {
    check(args, 2, ["project"]);
    return client.get(`/api/projects/${project()}/team`);
  }
  if (action === "work" && (args.words[1] === "assign" || args.words[1] === "handoff")) {
    const assign = args.words[1] === "assign";
    check(args, assign ? 3 : 4, ["project", "operation", "reason", ...(assign ? ["to", "team-version", "task-version"] : ["version", ...(args.words[2] === "send-back" ? ["condition"] : [])])]);
    const n = (key: string) => {
      const value = option(args, key);
      if (!value || !/^[1-9]\d*$/.test(value)) throw new UsageError(`--${key} must be a positive integer.`);
      return Number(value);
    };
    const base = { projectId: project(), operationId: operation(), taskId: uuid(args.words[assign ? 2 : 3], "Task") };
    const reason = option(args, "reason");
    if (!reason?.trim()) throw new UsageError("Give the scope, evidence or missing information with --reason.");
    if (assign) return issue(commandSchema.parse({ ...base, type: "team.dispatch", to: option(args, "to"),
      expectedTaskVersion: n("task-version"), expectedTeamVersion: n("team-version"), reason }));
    const action = args.words[2], expectedVersion = n("version");
    if (action === "approve") return issue({ ...base, type: "task.handoff.approve", expectedVersion, reason });
    if (action === "send-back") return issue({ ...base, type: "task.handoff.sendBack", expectedVersion, reason, conditionNumber: n("condition") });
    return issue(commandSchema.parse(action === "release" ? { ...base, type: "task.handoff.release", expectedVersion, reason }
      : { ...base, type: "task.handoff.respond", expectedVersion, action, evidence: reason }));
  }
  if (action === "drain") {
    // Instance drain (docs/architecture/deployment.md §2): maintainers only for start and release; not project scoped.
    const mode = args.words[1];
    if (mode === "status" || mode === "history") { check(args, 2); return client.get(mode === "status" ? "/api/instance/drain" : "/api/instance/drain/history"); }
    if (mode === "start" || mode === "release") {
      check(args, 2, ["reason"]);
      const reason = option(args, "reason");
      if (!reason?.trim()) throw new UsageError(`drain ${mode} requires --reason TEXT (it is recorded with your identity and the time).`);
      return client.post("/api/instance/drain", { action: mode, reason });
    }
    throw new UsageError("Use drain status | history | start --reason TEXT | release --reason TEXT.");
  }
  if(action==="seat"){
    return seatCommand({words:args.words,client,projectId:project(),option:name=>option(args,name),
      only:(count,allowed)=>check(args,count,allowed),uuid,usage:message=>new UsageError(message),
      diagnostic:value=>io.stderr(JSON.stringify(value)+"\n"),
      body:async(file,inline)=>{
        const stdin=args.options.has("stdin");
        if([!!file,!!inline,stdin].filter(Boolean).length!==1)
          throw new UsageError("Give the text with exactly one of --content TEXT, --file TEXT_FILE or --stdin.");
        let content:string;
        try{content=inline!==undefined?inline.trim():await readMessageBody(file,io.stdin?.()??process.stdin);}
        catch(error){if(error instanceof MessageBodyError)throw new UsageError(error.message);throw error;}
        if(!content||content.length>16000)throw new UsageError("The text must be 1..16000 characters.");
        return content;
      }});
  }
  if(action==="session"&&args.words[1]==="prepare"){
    check(args,2,["file"]);
    const file=option(args,"file");if(!file)throw new UsageError("session prepare requires --file PRIVATE_JSON");
    return prepareSession(JSON.parse(await readFile(file,"utf8")),client,store,origin,token,
      await verifiedActor(),value=>io.stderr(JSON.stringify(value)+"\n"));
  }
  if(action==="session"&&args.words[1]==="profile"){
    const mode=args.words[2],sessionId=uuid(args.words[3],"Session"),projectId=project();
    if(mode==='show'){
      check(args,4,["project"]);
      const sessions=await client.get(`/api/projects/${projectId}/runtime/sessions`);
      const current=Array.isArray(sessions)?sessions.find(value=>record(value)?.id===sessionId):null;
      if(!current)throw new UsageError('Managed Session is unavailable in this project.');
      const recovery=await client.get(`/api/projects/${projectId}/runtime/sessions/${sessionId}/recovery`);
      return {session:current,recovery};
    }
    if(mode==='set'){
      check(args,4,["project","model","effort","reason","evidence-ref","operation"]);
      const reasoningEffort=option(args,"effort"),reason=option(args,"reason"),evidenceRef=option(args,"evidence-ref");
      if(!reasoningEffort||!reason||!evidenceRef)
        throw new UsageError('profile set requires --effort, --reason and --evidence-ref (--model defaults to the Session\'s current model).');
      const sessions=await client.get(`/api/projects/${projectId}/runtime/sessions`);
      const current=Array.isArray(sessions)?record(sessions.find(value=>record(value)?.id===sessionId)):null;
      const profile=record(current?.executionProfile);
      const revision=record(profile?.revision);
      if(!current||!revision||typeof current.version!=='number'||typeof revision.revisionId!=='string')
        throw new UsageError('Current managed Session profile is unavailable; use session profile show.');
      // Without --model the model in force is kept: the confirmed one, not a pending head that was never activated.
      const model=option(args,"model")??(typeof profile?.activeModel==='string'?profile.activeModel:typeof revision.model==='string'?revision.model:undefined);
      if(!model)throw new UsageError('The Session has no recorded model; pass --model.');
      const operationId=option(args,"operation")?uuid(option(args,"operation"),"Operation"):randomUUID();
      const command=commandSchema.parse({type:'runtime.session.executionProfile.revise',projectId,sessionId,
        operationId,expectedVersion:current.version,expectedExecutionProfileRevisionId:revision.revisionId,
        model,reasoningEffort,reason,evidenceRef});
      return dispatchMutation(client,store,origin,token,{id:operationId,operationId,projectId,
        kind:command.type,path:'/api/commands',body:command,confirmation:'command',
        recovery:{kind:'core',path:`/api/projects/${projectId}/operations/${operationId}`}},
        value=>io.stderr(JSON.stringify(value)+'\n'),await verifiedActor());
    }
    throw new UsageError('Use session profile show or session profile set.');
  }
  if(action==="session"&&args.words[1]==="input"){
    // Send to an owned Session: insert into the running Turn (or start one when idle), or queue as an ordinary message.
    // One input ID is one intent: a repeat answers from what the service saved for that ID before it decides anything else.
    const kind=args.words[2],sessionId=uuid(args.words[3],"Session"),projectId=project();
    const base=`/api/projects/${projectId}`;
    const notFound=(error:unknown)=>error instanceof CliApiError&&error.status===404;
    /** What the service saved under this input ID: a direct input receipt, an ordinary message, or nothing. */
    const saved=async(inputId:string)=>{
      try{return {via:"direct-input" as const,value:await client.get(`${base}/sessions/${sessionId}/direct-inputs/${inputId}`)};}
      catch(error){if(!notFound(error))throw error;}
      try{return {via:"message" as const,value:await client.get(`${base}/session-messages/${inputId}`)};}
      catch(error){if(!notFound(error))throw error;}
      return null;
    };
    const answer=(found:NonNullable<Awaited<ReturnType<typeof saved>>>,inputId:string,extra:Record<string,unknown>={})=>
      found.via==="direct-input"?{inputId,via:"direct-input",...directInputOutcome(found.value),receipt:found.value,...extra}
        :{inputId,via:"message",...queuedMessageOutcome(found.value),detail:found.value,...extra};
    if(kind==="show"){
      // Read only. Checking the original against the native history can change the saved state (an input nothing matched becomes
      // unknown), and a lost reply tells the person to run show at once: that must never move a request still in flight.
      check(args,5,["project"]);
      const inputId=uuid(args.words[4],"Input");
      const found=await saved(inputId);
      if(!found)throw new ReceiptError("INPUT_NOT_FOUND","No input or message with this ID in this Session.",{inputId});
      if(found.via==="direct-input"){
        const receipt=record(found.value);
        if(receipt&&(["attempted","unknown"].includes(String(receipt.state))||receipt.state==="accepted"&&!receipt.nativeItemId))
          return answer(found,inputId,{reconciled:false,
            next:`Not checked against the native history (show only reads). If it stays unclear, run: session input reconcile ${sessionId} ${inputId} --project ${projectId} (never sends the text again).`});
      }
      return answer(found,inputId);
    }
    if(kind==="reconcile"){
      // The explicit check: the original input is looked for once in the bounded native history (read only on the runtime; it can mark
      // an input nothing matched as unknown). It never sends the text again.
      check(args,5,["project"]);
      const inputId=uuid(args.words[4],"Input");
      const found=await saved(inputId);
      if(!found||found.via!=="direct-input")throw new ReceiptError("INPUT_NOT_FOUND","No direct input with this ID in this Session (a queued message is read with session input show).",{inputId});
      try{
        const reconciled=await client.post(`${base}/sessions/${sessionId}/direct-inputs/${inputId}/reconcile`,{});
        return answer({via:"direct-input",value:reconciled},inputId,{reconciled:true});
      }catch(error){
        if(!(error instanceof CliApiError))throw error;
        return answer(found,inputId,{reconciled:false,reconcileError:{code:error.code,status:error.status,data:error.data}});
      }
    }
    if(kind!=="send")throw new UsageError("Use session input send SESSION_UUID --mode insert|queue ..., session input show SESSION_UUID INPUT_UUID, or session input reconcile SESSION_UUID INPUT_UUID.");
    check(args,4,["project","mode","content","file","input","operation","context-task","context-revision"]);
    const task = option(args,"context-task"), revision = option(args,"context-revision");
    if (!!task !== !!revision) throw new UsageError("Give --context-task and --context-revision together.");
    const context = task ? {taskId:uuid(task,"Context Task"),taskRevisionId:uuid(revision,"Context revision")} : undefined;
    const how=option(args,"mode");
    if(how!=="insert"&&how!=="queue")throw new UsageError("--mode must be insert or queue.");
    const file=option(args,"file"),inline=option(args,"content");
    if(!!file===!!inline)throw new UsageError("Give the text with exactly one of --content TEXT or --file TEXT_FILE.");
    let content:string;
    try{content=file?await readMessageBody(file,io.stdin?.()??process.stdin):inline!.trim();}
    catch(error){if(error instanceof MessageBodyError)throw new UsageError(error.message);throw error;}
    if(!content||content.length>16000)throw new UsageError("The text must be 1..16000 characters.");
    const given=option(args,"input")?uuid(option(args,"input"),"Input"):null;
    const inputId=given??randomUUID();
    const operationId=option(args,"operation")?uuid(option(args,"operation"),"Operation"):randomUUID();
    const identity={inputId,operationId};
    if(given){
      const found=await saved(inputId);
      if(found){
        const savedRecord = found.via === "direct-input" ? record(found.value) : record(record(found.value)?.message);
        const savedContext = record(savedRecord?.context);
        if (savedContext?.taskId !== context?.taskId || savedContext?.taskRevisionId !== context?.taskRevisionId)
          throw new ReceiptError("INPUT_ID_REUSED","This input ID belongs to a different Task context.",{inputId});
        const told=answer(found,inputId) as {outcome?:string};
        // Same ID, saved result: answer with it, whichever way the repeat asked. A direct input that was not refused is never queued again.
        if(how==="queue"&&found.via==="direct-input"&&told.outcome!=="queued_after_change"&&told.outcome!=="rejected")
          throw new ReceiptError("INPUT_ID_IS_DIRECT_INPUT",`This input ID is already a direct input (${told.outcome}); read it with session input show instead of queueing the text again.`,told);
        // An input the runtime plainly refused (nothing was sent, no message saved) may be queued under the same ID: the service allows
        // an ordinary message under the ID of a refused input and still refuses one under an input that was not refused.
        const refusedPlainly=how==="queue"&&found.via==="direct-input"&&told.outcome==="rejected";
        if(!refusedPlainly&&!(how==="queue"&&found.via==="message"))return {mode:how,...identity,repeated:true,...told};
      }
    }
    if(how==="queue"){
      const command=commandSchema.parse({type:"session.message.post",projectId,operationId,messageId:inputId,
        target:{kind:"owned",sessionId},content,context});
      await dispatchMutation(client,store,origin,token,{id:operationId,operationId,projectId,kind:command.type,path:"/api/commands",
        body:command,confirmation:"command",recovery:{kind:"core",path:`${base}/operations/${operationId}`}},
        value=>io.stderr(JSON.stringify(value)+"\n"),await verifiedActor());
      // Saved by now, whatever the reading says. The service's own words for one that failed are to try again, and this command run again without its IDs
      // would send the text twice.
      const detail=await client.get(`${base}/session-messages/${inputId}`).catch(()=>{
        throw new ReceiptError("RESULT_UNCONFIRMED",`The message was saved and could not be read back. Run: session input show ${sessionId} ${inputId} --project ${projectId}; do not send the text again.`,identity);
      });
      return {mode:"queue",...identity,via:"message",...queuedMessageOutcome(detail),detail};
    }
    // Insert: the service reads this sender's authorization and the Session's Turn; a missing grant is named, not guessed.
    const query = context ? "?" + new URLSearchParams(context) : "";
    const capability=await client.get(`${base}/sessions/${sessionId}/direct-input-capability${query}`);
    // Two readings only mean the Turn is in the middle of changing (it just ended, or is not bound yet): not a missing authorization. The
    // service decides under its lock and saves the text as one queued message under this ID, so the person is not sent back to --mode queue.
    const timing=["NATIVE_TURN_NOT_ACTIVE","SESSION_BUSY"].includes(String(record(capability)?.reasonCode));
    const missing=timing?null:missingForInsert(capability);
    if(missing)throw new ReceiptError("INSERT_NOT_AVAILABLE",`Cannot insert into this Session: ${missing}. Use --mode queue to save an ordinary message instead.`,capability);
    const cap=record(capability)!;
    const body={inputId,operationId,content,...(context ? {context} : {}),expectedTurnId:cap.mode==="steer"&&!timing?cap.expectedTurnId:null};
    io.stderr(JSON.stringify({inputId,operationId,note:"keep these IDs: if the outcome is unknown, read them with session input show, or repeat this command with --input and --operation"})+"\n");
    try{
      const receipt=await client.post(`${base}/sessions/${sessionId}/direct-inputs`,body);
      return {mode:"insert",...identity,via:"direct-input",...directInputOutcome(receipt),receipt};
    }catch(error){
      // Exit code 3 like every unconfirmed mutation: the original input is saved or not, only its ID can tell.
      if(error instanceof CliApiError&&error.unconfirmed)
        throw new ReceiptError("RESULT_UNCONFIRMED",`The result is unknown. Run: session input show ${sessionId} ${inputId} --project ${projectId} (read only; session input reconcile checks the native history if it stays unclear); do not send the text again under another ID.`,identity);
      throw error;
    }
  }
  if(action==="session"&&args.words[1]==="identity"){
    const mode=args.words[2],sessionKey=args.words[3],projectId=project();
    if(!sessionKey||! /^(owned|external):[0-9a-fA-F-]{36}$/.test(sessionKey))
      throw new UsageError('Use an exact owned:UUID or external:UUID Session key.');
    const [kind,rawId]=sessionKey.split(':');
    if(kind==='owned')uuid(rawId,'Session');else uuid(rawId,'HostLink');
    if(mode==='show'){
      check(args,4,['project']);
      const snapshot=record(await client.get(`/api/projects/${projectId}/session-work/${encodeURIComponent(sessionKey)}`));
      return record(snapshot?.session)?.identity??null;
    }
    if(mode==='set'){
      check(args,4,['project','color','mark','reason','operation']);
      const color=option(args,'color'),mark=option(args,'mark'),reason=option(args,'reason');
      if(!color||!mark||!reason)throw new UsageError('identity set requires --color, --mark and --reason.');
      const snapshot=record(await client.get(`/api/projects/${projectId}/session-work/${encodeURIComponent(sessionKey)}`));
      const identity=record(record(snapshot?.session)?.identity);
      if(!identity||typeof identity.version!=='number')throw new UsageError('Persisted Session identity is unavailable.');
      const target=record(identity.target);
      if(!target || target.kind!==kind || (kind==='owned' && typeof target.sessionId!=='string') ||
        (kind==='external' && typeof target.linkId!=='string'))
        throw new UsageError('Persisted Session identity target is unavailable.');
      const operationId=option(args,'operation')?uuid(option(args,'operation'),'Operation'):randomUUID();
      const command=commandSchema.parse({type:'session.identity.set',projectId,operationId,target,
        expectedVersion:identity.version,color,mark,reason});
      const result=await dispatchMutation(client,store,origin,token,{id:operationId,operationId,projectId,
        kind:command.type,path:'/api/commands',body:command,confirmation:'command',
        recovery:{kind:'core',path:`/api/projects/${projectId}/operations/${operationId}`}},
        value=>io.stderr(JSON.stringify(value)+'\n'),await verifiedActor());
      return {result,identity:record(record(await client.get(`/api/projects/${projectId}/session-work/${encodeURIComponent(sessionKey)}`))?.session)?.identity??null};
    }
    throw new UsageError('Use session identity show or set.');
  }
  if(action==="role"&&args.words[1]==="runtime"){
    const mode=args.words[2],roleId=uuid(args.words[3],"Role"),projectId=project();
    const path=`/api/projects/${projectId}/roles/${roleId}/runtime`;
    if(mode==="show"){check(args,4,["project"]);return client.get(path);}
    if(mode==="set"){
      check(args,4,["project","provider","project-skills","personal","builtin","add","remove","reason","operation"]);
      const reason=option(args,"reason");
      if(!reason)throw new UsageError("role runtime set requires --reason.");
      const view=record(await client.get(path));
      const selection=record(view?.selection),binding=record(view?.binding);
      if(!view||!selection||typeof view.provider!=="string")throw new UsageError("Current Role runtime is unavailable; use role runtime show.");
      const toggle=(key:string,current:unknown)=>{
        const value=option(args,key);
        if(value===undefined)return current;
        if(value!=="on"&&value!=="off")throw new UsageError(`--${key} takes on or off.`);
        return value==="on";
      };
      const names=(key:string,current:unknown)=>{
        const value=option(args,key);
        if(value===undefined)return current;
        return value==="none"?[]:value.split(",").map(item=>item.trim()).filter(Boolean);
      };
      const operationId=option(args,"operation")?uuid(option(args,"operation"),"Operation"):randomUUID();
      const command=commandSchema.parse({type:"role.runtime.set",projectId,roleId,operationId,
        expectedRevision:typeof binding?.revision==="number"?binding.revision:0,
        provider:option(args,"provider")??view.provider,
        skills:{project:toggle("project-skills",selection.project),personal:toggle("personal",selection.personal),
          builtin:toggle("builtin",selection.builtin),add:names("add",selection.add),remove:names("remove",selection.remove)},reason});
      const result=await dispatchMutation(client,store,origin,token,{id:operationId,operationId,projectId,
        kind:command.type,path:"/api/commands",body:command,confirmation:"command",
        recovery:{kind:"core",path:`/api/projects/${projectId}/operations/${operationId}`}},
        value=>io.stderr(JSON.stringify(value)+"\n"),await verifiedActor());
      return {result,runtime:await client.get(path)};
    }
    throw new UsageError("Use role runtime show or role runtime set.");
  }
  if (action === "session") { check(args, 1); return client.get("/api/session"); }
  if (action === "models") { check(args, 1, ["project"]); return client.get(`/api/projects/${project()}/runtime/models`); }
  if (action === "project") { check(args, 2); return client.get(`/api/projects/${uuid(args.words[1], "Project")}`); }
  if (action === "get") { check(args, 2); return client.get(args.words[1]!); }
  if (action === "command") {
    const file = args.words[1] === "run" ? args.words[2] : args.words[1];
    check(args, args.words[1] === "run" ? 3 : 2, ["for-message"]);
    // A task created for a group's message: the group that sent it is recorded as the task's origin and told what becomes of it.
    const forMessage = option(args, "for-message");
    if (forMessage !== undefined && !uuidValue(forMessage)) throw new UsageError("--for-message takes the UUID of the message the task answers.");

    if (!file) throw new UsageError("command run requires a JSON file.");
    const source = JSON.parse(await readFile(file, "utf8"));
    const business = isManifestCommand(source) ? manifestCommandSchema.safeParse(source) : commandSchema.safeParse(source), orchestration = business.success ? null : orchestrationCommandSchema.safeParse(source);
    if (!business.success && !orchestration?.success) {
      // Name the failing fields and the schema's own message (it carries accepted formats and examples) rather than only pointing at the schema.
      const type = record(source)?.type;
      const known = typeof type === "string" && [...commandSchema.options, ...manifestCommandSchema.options].some(option => option.shape.type.value === type);
      const issues = (known ? business.error : orchestration!.error).issues.slice(0, 3)
        .map(issue => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
      throw new UsageError(`Input does not match a business or orchestration command schema; use command schema TYPE. ${issues}`);
    }
    const command = business.success ? business.data : orchestration?.success ? orchestration.data : null;
    if (!command) throw new UsageError("Input does not match a command schema.");
    if (forMessage) {
      if (command.type !== "task.create") throw new UsageError("--for-message goes with a task.create command.");
      // Say at once when the message's group is not known, before the task exists without one.
      try { await client.get(`/api/projects/${command.projectId}/messages/${forMessage.trim()}/origin-group`); }
      catch (error) {
        if (error instanceof CliApiError && error.status === 404)
          throw new UsageError("No group is known for this message (its sender's Session was not recorded, or it is no group assistant's): create the task without --for-message, then set its origin with origin TASK --session SESSION --reason TEXT.");
        throw error;
      }
      client = client.with({ "x-evoloop-origin-message": forMessage.trim() });
    }
    const orchestrationRoute = !business.success;
    return dispatchMutation(client, store, origin, token, { id: command.operationId, operationId: command.operationId,
      projectId: command.projectId, kind: command.type, path: orchestrationRoute ? "/api/orchestration/commands" : "/api/commands", body: command, confirmation: "command",
      recovery: { kind: orchestrationRoute ? "orchestration" : "core", path: `/api/projects/${command.projectId}/${orchestrationRoute ? "orchestration/" : ""}operations/${command.operationId}` } }, value => io.stderr(JSON.stringify(value) + "\n"), await verifiedActor());
  }
  if (action === "request") {
    check(args, 2, ["project", "file", "id", "receipt"]);
    const file = option(args, "file"); if (!file) throw new UsageError("request requires --file JSON_FILE; see request types.");
    const intent = prepareRequest(args.words[1]!, project(), JSON.parse(await readFile(file, "utf8")), option(args, "id"), option(args, "receipt"));
    return dispatchMutation(client, store, origin, token, intent, value => io.stderr(JSON.stringify(value) + "\n"), await verifiedActor());
  }
  if (action === "receipts") {
    check(args, 3);
    if (!["reconcile", "retry"].includes(args.words[1] ?? "")) throw new UsageError("Use receipts reconcile UUID or retry UUID.");
    const id = uuid(args.words[2], "Receipt"), actor = await verifiedActor();
    const result = args.words[1] === "retry"
      ? await retryReceipt(client, store, origin, token, id, value => io.stderr(JSON.stringify(value) + "\n"), actor)
      : await reconcileReceipt(client, store, origin, token, id, actor);
    if (result.state === "rejected") throw new ReceiptError("OPERATION_REJECTED", "The saved intent was rejected.", result.result ?? result.lastError);
    return result;
  }
  const projectId = project(), prefix = `/api/projects/${projectId}`;
  if (action === "work") {
    if (args.words[1] === "send") {
      check(args, 3, ["project", "file", "stdin", "context-task", "context-revision", "reply-to", "operation", "message-id"]);
      const source = mode(args, ["file", "stdin"]);
      if (!source) throw new UsageError("work send requires --file BODY.txt or --stdin.");
      const target = parseSessionTarget(args.words[2]!);
      const contextTask = option(args, "context-task"), contextRevision = option(args, "context-revision");
      if (!!contextTask !== !!contextRevision)
        throw new UsageError("work send requires --context-task and --context-revision together.");
      const content = await readMessageBody(option(args, "file"), io.stdin?.() ?? process.stdin);
      const operationId = option(args, "operation") ? uuid(option(args, "operation"), "Operation") : randomUUID();
      const messageId = option(args, "message-id") ? uuid(option(args, "message-id"), "Message") : randomUUID();
      const command = commandSchema.parse({
        type: "session.message.post", projectId, operationId, messageId, target, content,
        ...(contextTask ? { context: { taskId: uuid(contextTask, "Context Task"), taskRevisionId: uuid(contextRevision, "Context revision") } } : {}),
        ...(option(args, "reply-to") ? { replyToMessageId: uuid(option(args, "reply-to"), "Reply target") } : {}),
      });
      const result = await dispatchMutation(client, store, origin, token, { id: operationId, operationId, projectId,
        kind: command.type, path: "/api/commands", body: command, confirmation: "command",
        recovery: { kind: "core", path: `${prefix}/operations/${operationId}` } },
        value => io.stderr(JSON.stringify(value) + "\n"), await verifiedActor());
      let detail: unknown;
      try { detail = await client.get(`${prefix}/session-messages/${messageId}`); }
      catch (error) {
        throw new ReceiptError("MESSAGE_READBACK_FAILED", "The message was saved but its exact content could not be read back.",
          { messageId, operationId, result, cause: error instanceof Error ? error.message : "unknown" });
      }
      const message = record(record(detail)?.message);
      if (!message || message.content !== content)
        throw new ReceiptError("MESSAGE_CONTENT_MISMATCH", "Server readback does not match the UTF-8 body that was sent.",
          { messageId, operationId, sentCharacters: content.length, sentUtf8Bytes: Buffer.byteLength(content, "utf8"),
            readbackCharacters: typeof message?.content === "string" ? message.content.length : null });
      return { result, message, readbackVerified: true,
        content: { characters: content.length, utf8Bytes: Buffer.byteLength(content, "utf8") } };
    }
    if (args.words[1] === "acceptance") {
      if (args.words[2] === "read" || args.words[2] === "observe") {
        check(args,4,["project","task","file"]);
        const file=option(args,"file");if(!file)throw new UsageError("Acceptance read/observe requires --file BODY.json.");
        const raw=JSON.parse(await readFile(file,"utf8")) as Record<string,unknown>;
        raw.relayId=uuid(args.words[3],"Acceptance arrangement");
        const task=option(args,"task")??(typeof raw.taskId==="string"?raw.taskId:undefined);
        if(!task)throw new UsageError("Acceptance read/observe requires --task TASK_UUID.");
        raw.taskId=uuid(task,"Task");
        const intent=prepareRequest(`acceptance.${args.words[2]}`,project(),raw,args.words[3]);
        return dispatchMutation(client,store,origin,token,intent,value=>io.stderr(JSON.stringify(value)+"\n"),await verifiedActor());
      }
      check(args,args.words[2]?3:2,["project","limit","cursor","brief"]);
      const brief=args.options.has("brief");
      if(args.words[2] === "mine"){
        if(brief)throw new UsageError("--brief does not apply to work acceptance mine; it is already a short list.");
        return client.get(`${prefix}/acceptance-relay/mine?direct=1`);
      }
      if(args.words[2]){
        const relays=await client.get(`${prefix}/tasks/${uuid(args.words[2],"Task")}/acceptance-relay${brief ? "" : "?direct=1"}`);
        return brief?briefRelays(relays as Record<string,any>):relays;
      }
      const limit=option(args,"limit")??"50",cursor=option(args,"cursor");
      const overview=await client.get(`${prefix}/acceptance-relay/overview?limit=${encodeURIComponent(limit)}${cursor?`&cursor=${encodeURIComponent(cursor)}`:""}`);
      return brief?briefAcceptanceOverview(overview as Record<string,any>):overview;
    }
    if (args.words[1] === "squads") {
      check(args, 2, ["project", "day"]);
      const day = option(args, "day");
      if (!day) throw new UsageError("Give the day: work squads --day 2026-12-26.");
      return client.get(`${prefix}/squads/day?${new URLSearchParams({ day })}`);
    }
    if (args.words[1] === "retirement") {
      check(args,3,["project"]);
      return client.get(`${prefix}/runtime/sessions/${uuid(args.words[2],"Session")}/retirement`);
    }
    if (args.words[1] === "manual-stop-preview") {
      check(args, 3, ["project"]);
      return client.get(`${prefix}/session-messages/${uuid(args.words[2], "Message")}/manual-stop-preview`);
    }
    if (args.words[1] === "status") {
      check(args, 3, ["project", "message"]);
      const snapshotPath = sessionWorkPath(["snapshot", args.words[2]!], new Map([["project", projectId]]));
      const messageId = option(args, "message") ? uuid(option(args, "message"), "Message") : undefined;
      const snapshot = await client.get(`${prefix}${snapshotPath}`);
      const [detail, runtimeRead] = await Promise.all([
        messageId ? client.get(`${prefix}/session-messages/${messageId}`) : Promise.resolve(undefined),
        client.get(`${prefix}/runtime`).then(value => ({ state: "ok" as const, value }),
          () => ({ state: "failed" as const })),
      ]);
      try { return sessionStatus(snapshot, detail, messageId, runtimeRead); }
      catch (error) { throw new ReceiptError("INVALID_STATUS_SOURCE", error instanceof Error ? error.message : "Cannot verify status sources."); }
    }
    // The work board and the scheduling event stream (DEC-045 Q2).
    if (args.words[1] === "board") {
      check(args, 2, ["project", "brief"]);
      return client.get(`${prefix}/work-board${args.options.has("brief") ? "?brief=true" : ""}`);
    }
    if (args.words[1] === "events") {
      check(args, 2, ["project", "after", "limit", "from", "to", "category", "wait"]);
      const query = new URLSearchParams();
      for (const name of ["after", "limit", "from", "to", "category", "wait"]) { const value = option(args, name); if (value !== undefined) query.set(name, value); }
      const waitMs = Number(option(args, "wait") ?? 0) * 1000;
      return client.get(`${prefix}/work-board/events${query.size ? `?${query}` : ""}`, longPollTimeout(timeoutMs, waitMs));
    }
    if (args.words[1] === "metrics") {
      check(args, 2, ["project", "from", "to"]);
      const query = new URLSearchParams();
      for (const name of ["from", "to"]) { const value = option(args, name); if (value !== undefined) query.set(name, value); }
      return client.get(`${prefix}/work-board/metrics${query.size ? `?${query}` : ""}`);
    }
    // The whole of what waits for this identity: handoffs (as always), decision requests addressed to it, deliveries it is to use.
    if (args.words[1] === "inbox") {
      check(args, 2, ["project", "limit", "cursor"]);
      let handoffsPath: string;
      try { handoffsPath = sessionWorkPath(["inbox"], args.options); }
      catch (error) { throw new UsageError(error instanceof Error ? error.message : "Invalid Session work read parameters."); }
      const [handoffs, decisions, deliveries, liveUses] = await Promise.all([client.get(`${prefix}${handoffsPath}`),
        readLeg(() => client.get(`${prefix}/decisions-for-me`)), readLeg(() => client.get(`${prefix}/acceptance-relay/mine?direct=1`)),
        readLeg(() => client.get(`${prefix}/live-use`))]);
      return inboxView(handoffs, decisions, deliveries, liveUses);
    }
    // Everything handed over and waiting for real use; --due keeps those whose agreed date has come.
    if (args.words[1] === "live-use") {
      check(args, 2, ["project", "due"]);
      const view = await client.get(`${prefix}/live-use`) as { items: { due: boolean }[] };
      return args.options.has("due") ? { ...view, items: view.items.filter(item => item.due) } : view;
    }
    let path: string;
    try { path = sessionWorkPath(args.words.slice(1), args.options); }
    catch (error) { throw new UsageError(error instanceof Error ? error.message : "Invalid Session work read parameters."); }
    const updateWaitMs = args.words[1] === "updates" ? Number(option(args, "wait-ms") ?? 0) : 0;
    const read = await client.get(`${prefix}${path}`, longPollTimeout(timeoutMs, updateWaitMs));
    if (!args.options.has("brief")) return read;
    if (args.words[1] === "leader") return briefIndex(read as Record<string, any>);
    // work task: the Task, plus the arrangements that are current for it (a second small read; its failure leaves the Task brief intact).
    const relays = await client.get(`${prefix}/tasks/${args.words[2]}/acceptance-relay`).catch(() => null);
    return briefTaskWithRelays(read as Record<string, any>, relays as Record<string, any> | null);
  }
  if (action === "group") {
    const sendIO = {
      body: async () => {
        const file = option(args, "file"), text = option(args, "text");
        if ([file !== undefined, text !== undefined, args.options.has("stdin")].filter(Boolean).length !== 1) throw new UsageError("group send takes exactly one of --file BODY.txt, --stdin or --text TEXT.");
        try { return text ?? await readMessageBody(file, io.stdin?.() ?? process.stdin); }
        catch (error) { if (error instanceof MessageBodyError) throw new UsageError(error.message); throw error; }
      },
      command: env.EVOLOOP_GROUP_SEND_COMMAND, run: runGroupSendCommand, journal: new FileGroupSendJournal(env.EVOLOOP_STATE_DIR),
      onGateError: env.EVOLOOP_GROUP_SEND_ON_GATE_ERROR,
    };
    try { return await groupCommand({ words: args.words, option: key => option(args, key), has: key => args.options.has(key) }, client, projectId, sendIO); }
    catch (error) {
      if (error instanceof GroupUsageError) throw new UsageError(error.message);
      if (error instanceof GroupSendError) throw new MachineCommandError(error.code, error.message, error.data);
      throw error;
    }
  }
  if (action === "numbers") {
    check(args, 2, ["project", "installed", "checked", "code"]);
    const measure = args.words[1], installed = option(args, "installed"), checked = option(args, "checked");
    if (!measure || !installed || !checked) throw new UsageError(`Use: ${numbersHelp[0]}`);
    // It may run several queries of five seconds, and says so itself when one takes longer.
    return client.get(numbersPath(projectId, measure, { installed, checked, code: option(args, "code") }), env.EVOLOOP_TIMEOUT_MS === undefined ? 60_000 : timeoutMs);
  }
  if (action === "staffing") {
    if (args.words[1] !== "check") throw new UsageError("Use: staffing check --project UUID");
    check(args, 2, ["project"]);
    return client.get(`${prefix}/staffing-check`);
  }
  if (action === "capability") {
    const mode = args.words[1];
    const of = (): Record<string, string> => {
      const role = option(args, "role"), session = option(args, "session"), task = option(args, "task");
      if (role && session || !role && !session && !(mode === "show" && task)) throw new UsageError("Name --role UUID or --session UUID, one of the two.");
      return { ...(role ? { roleId: uuid(role, "Role") } : session ? { sessionId: uuid(session, "Session") } : {}), ...(task ? { taskId: uuid(task, "Task") } : {}) };
    };
    if (mode === "show") { check(args, 2, ["project", "role", "session", "task"]); return client.get(`${prefix}/capability-check?${new URLSearchParams(of())}`); }
    if (mode === "trial") { check(args, 3, ["project"]); return client.get(`${prefix}/capability-trials/${uuid(args.words[2], "Trial")}`); }
    if (mode === "history") {
      check(args, 2, ["project", "role", "limit"]);
      const role = option(args, "role"), limit = option(args, "limit");
      return client.get(`${prefix}/capability-trials?${new URLSearchParams({ ...(role ? { roleId: uuid(role, "Role") } : {}), ...(limit ? { limit } : {}) })}`);
    }
    if (mode === "try") {
      check(args, args.words.length === 3 ? 3 : 2, ["project", "role", "session", "task", "operation", "until-done"]);
      const operationId = option(args, "operation") ? uuid(option(args, "operation"), "Operation") : randomUUID();
      const wanted = args.words[2]?.split(",").map(item => item.trim()).filter(Boolean);
      io.stderr(JSON.stringify({ operationId }) + "\n");
      let trial = record(await client.post(`${prefix}/capability-trials`, { operationId, ...of(), ...(wanted ? { capabilities: wanted } : {}) }));
      if (!args.options.has("until-done")) return trial;
      const path = `${prefix}/capability-trials/${trial?.id}`, end = Date.now() + 20 * 60_000;
      let said: unknown = null;
      while (trial?.state !== "finished" && Date.now() < end) {
        const now = trial?.waitingFor ?? trial?.state;
        if (now !== said) io.stderr(JSON.stringify({ state: trial?.state, waitingFor: trial?.waitingFor ?? null }) + "\n");
        said = now;
        await new Promise(resolve => setTimeout(resolve, 3_000));
        trial = record(await client.get(path));
      }
      return trial;
    }
    throw new UsageError("Use capability show | try | history | trial.");
  }
  if (action === "goal") {
    if (args.words[1] !== "map") throw new UsageError("Use: goal map --project UUID [--time-zone IANA_NAME]");
    check(args, 2, ["project", "time-zone"]);
    const timeZone = option(args, "time-zone");
    if (args.options.has("time-zone") && !timeZone) throw new UsageError("--time-zone needs a value.");
    return client.get(`${prefix}/goal-map${timeZone ? `?${new URLSearchParams({ timeZone })}` : ""}`);
  }
  if (action === "allocations") {
    check(args, 1, ["project", "role", "session", "discussion", "limit", "cursor"]);
    try { return client.get(`${prefix}${allocationRelationsPath(args.options)}`); }
    catch (error) { throw new UsageError(error instanceof Error ? error.message : "Invalid allocation relation filter."); }
  }
  if (action === "list") {
    check(args, 2, ["project", "limit", "cursor", "task", "knowledge", "loop", "kind", "search", "status"]);
    const entity = args.words[1]!, orchestrationList = orchestrationLists[entity], suffix = listPaths[entity];
    if (args.options.has("kind") && entity !== "discussions" && entity !== "documents") throw new UsageError("--kind applies only to list discussions and list documents.");
    if ((args.options.has("search") || args.options.has("status")) && entity !== "documents") throw new UsageError("--search and --status apply only to list documents.");
    if (orchestrationList) {
      if (args.options.has("task") || args.options.has("knowledge") || args.options.has("limit") || args.options.has("cursor"))
        throw new UsageError("Orchestration list accepts only --project and --loop for inbox/dispatches.");
      const loop = option(args, "loop");
      if (entity === "loops" && loop || entity !== "loops" && !loop) throw new UsageError("Use --loop UUID for inbox/dispatches only.");
      return client.get(`${prefix}/orchestration/loops${loop ? `/${uuid(loop, "Loop")}/${orchestrationList}` : ""}`);
    }
    if (!suffix || args.options.has("loop")) throw new UsageError("Unknown list or unsupported --loop; use help.");
    const query = new URLSearchParams();
    if (entity === "documents") {
      // Newest current revision first; the server filters, searches titles over every document and counts.
      const kind = option(args, "kind"), status = option(args, "status"), search = option(args, "search");
      if (args.options.has("kind") && (!kind || !documentListKinds.includes(kind))) throw new UsageError(`--kind must be one of ${documentListKinds.join(", ")}.`);
      if (args.options.has("status") && (!status || !["draft", "published", "archived", "active"].includes(status))) throw new UsageError("--status must be draft, published, archived, or active.");
      if (args.options.has("search") && !search?.trim()) throw new UsageError("--search needs a non-empty title text.");
      if (kind) query.set("kind", kind);
      if (status) query.set("status", status);
      if (search) query.set("search", search.trim());
    } else if (args.options.has("kind")) {
      const kind = option(args, "kind");
      if (!kind || !["allocation", "direction", "task_collaboration"].includes(kind))
        throw new UsageError("--kind must be allocation, direction, or task_collaboration.");
      query.set("kind", kind);
    }
    if (args.options.has("limit") || args.options.has("cursor")) {
      if (!["tasks", "documents", "goals", "discussions", "roles", "evaluations", "knowledge", "candidates"].includes(entity)) throw new UsageError("This endpoint is not paginated; omit --limit/--cursor.");
      const limit = Number(option(args, "limit") ?? 50); if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UsageError("--limit must be 1..100.");
      query.set("limit", String(limit)); const cursor = option(args, "cursor");
      if (cursor) query.set("cursor", ["knowledge", "candidates", "documents"].includes(entity) ? cursor : uuid(cursor, "Cursor"));
    }
    if (args.options.has("task") || args.options.has("knowledge")) {
      if (entity !== "evaluations") throw new UsageError("--task/--knowledge filters apply only to evaluations.");
      if (args.options.has("task")) query.set("taskId", uuid(option(args, "task"), "Task"));
      if (args.options.has("knowledge")) query.set("knowledgePageId", uuid(option(args, "knowledge"), "Knowledge page"));
    }
    return client.get(`${prefix}/${suffix}${query.size ? `?${query}` : ""}`);
  }
  if (action === "evaluation") {
    check(args, 2, ["project", "revision"]); const rev = revision();
    return client.get(`${prefix}/evaluations/${uuid(args.words[1], "Evaluation")}${rev ? `?revision=${rev}` : ""}`);
  }
  if (action === "origin") {
    check(args, 2, ["project", "message", "session", "reason"]);
    const task = uuid(args.words[1], "Task"), message = option(args, "message"), session = option(args, "session"), reason = option(args, "reason");
    const path = `${prefix}/tasks/${task}/group-origin`;
    if (message === undefined && session === undefined) {
      if (reason !== undefined) throw new UsageError("--reason goes with --message or --session.");
      return client.get(path);
    }
    if ((message === undefined) === (session === undefined)) throw new UsageError("origin takes one of --message or --session.");
    if (!reason?.trim()) throw new UsageError("Setting an origin needs --reason TEXT: it is kept with the record.");
    return client.put(path, { ...(message !== undefined ? { messageId: uuid(message, "Message") } : { sessionId: uuid(session, "Session") }), reason: reason.trim() });
  }
  if (action === "evaluation-source") {
    check(args, 2, ["project"]);
    return client.get(`${prefix}/evaluations/source-task/${uuid(args.words[1], "Source Task")}`);
  }
  if (action === "evaluation-packet") {
    check(args, 2, ["project", "revision", "attempt"]);
    return client.get(`${prefix}/evaluations/${uuid(args.words[1], "Evaluation")}/attempts/${uuid(option(args, "attempt"), "Attempt")}/packet?revision=${uuid(option(args, "revision"), "Evaluation revision")}`);
  }
  if (action === "task" || action === "document") {
    check(args, 2, action === "task" ? ["project", "revision", "history"] : ["project", "revision"]);
    mode(args, ["revision", "history"]); const rev = revision();
    return client.get(`${prefix}/${action}s/${uuid(args.words[1], action)}${rev ? `/revisions/${rev}` : args.options.has("history") ? "/revisions" : ""}`);
  }
  if (action === "context") { check(args, 2, ["project", "revision"]); return readTaskContext(client, projectId, uuid(args.words[1], "Task"), revision()); }
  if (action === "materials") {
    check(args, 2, ["project", "revision"]);
    return materialCatalog(client, projectId, uuid(args.words[1], "Task"), uuid(option(args, "revision"), "Fixed Task revision"));
  }
  if (action === "handoff") {
    check(args, 2, ["project", "hash"]);
    return materialHandoff(client, projectId, uuid(args.words[1], "Run"), fixedHash(option(args, "hash"), "Run input hash"));
  }
  if (action === "run-input") {
    check(args, 2, ["project", "hash", "cursor", "limit", "out"]);
    const cursor = Number(option(args, "cursor") ?? "0"), limit = Number(option(args, "limit") ?? "4096");
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 8192 ||
        option(args, "out") && (option(args, "cursor") || option(args, "limit")))
      throw new UsageError("Run input uses a nonnegative byte cursor and 1..8192 limit; --out reads the whole fixed input.");
    return materialRunInput(client, projectId, uuid(args.words[1], "Run"),
      fixedHash(option(args, "hash"), "Run input hash"), cursor, limit, option(args, "out"));
  }
  if (action === "body") {
    check(args, 2, ["project", "revision", "hash", "cursor", "limit"]);
    const cursor = Number(option(args, "cursor") ?? "0"), limit = Number(option(args, "limit") ?? "4096");
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 8192)
      throw new UsageError("Body --cursor must be a nonnegative byte offset and --limit must be 1..8192.");
    return materialBody(client, projectId, uuid(args.words[1], "Document"),
      uuid(option(args, "revision"), "Fixed document revision"), fixedHash(option(args, "hash"), "Document hash"), cursor, limit);
  }
  if (action === "asset") {
    check(args, 2, ["project", "revision", "hash", "id", "asset-hash", "out"]);
    return materialAsset(client, projectId, uuid(args.words[1], "Document"),
      uuid(option(args, "revision"), "Fixed document revision"), uuid(option(args, "id"), "Asset blob"),
      fixedHash(option(args, "hash"), "Document hash"), fixedHash(option(args, "asset-hash"), "Asset hash"), option(args, "out"));
  }
  if (action === "original") {
    check(args, 2, ["project", "revision", "out"]);
    const original = await readOriginal(client, projectId, uuid(args.words[1], "Document"), uuid(option(args, "revision"), "Fixed document revision"));
    const destination = option(args, "out");
    return destination ? { status: "exported", directory: await exportOriginal(original, destination), revision: original.revision } : original;
  }
  if (action === "knowledge") {
    check(args, 2, ["project", "revision", "history", "graph"]); const selected = mode(args, ["revision", "history", "graph"]);
    const suffix = selected === "revision" ? `?revision=${revision()}` : selected ? `/${selected}` : "";
    return client.get(`${prefix}/knowledge/pages/${uuid(args.words[1], "Knowledge")}${suffix}`);
  }
  if (action === "candidate" || action === "operation") { check(args, 2, ["project"]); return client.get(`${prefix}/${action === "candidate" ? "knowledge/candidates" : "operations"}/${uuid(args.words[1], action)}`); }
  if (action === "read") {
    check(args, 3, ["project", "cursor", "turn-cursor", "limit", ...readModes]); const kind = args.words[1]!, objectId = uuid(args.words[2], "Object"), selected = mode(args, readModes);
    const traceRead = kind === "run" && selected === "trace", dispatchRead = kind === "schedule" && selected === "dispatches";
    if ((option(args, "cursor") || option(args, "turn-cursor")) && !traceRead && !dispatchRead)
      throw new UsageError("--cursor applies to read run --trace or read schedule --dispatches; --turn-cursor applies only to read run --trace.");
    if (option(args, "turn-cursor") && dispatchRead) throw new UsageError("--turn-cursor applies only to read run --trace.");
    if (option(args, "limit") && !dispatchRead) throw new UsageError("--limit applies only to read schedule --dispatches.");
    const limit = option(args, "limit");
    if (limit !== undefined && (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100)) throw new UsageError("--limit must be 1..100.");
    const orchestration = orchestrationReads[kind];
    if (orchestration) {
      if (selected && !orchestration.modes.includes(selected)) throw new UsageError("Unsupported orchestration read mode.");
      return client.get(`${prefix}/orchestration/${orchestration.path}/${objectId}${selected ? `/${selected}` : ""}`);
    }
    const definition = reads[kind]; if (!definition || selected && !definition.modes.includes(selected)) throw new UsageError("Unsupported object or read mode; use help.");
    if (definition.list && !selected) {
      const result = await client.get(`${prefix}/${definition.path}`), entries = Array.isArray(result) ? result : record(result)?.items;
      const found = Array.isArray(entries) ? entries.find(value => record(value)?.id === objectId) : undefined;
      if (!found) throw new ReceiptError("OBJECT_NOT_FOUND", "Object was absent from this bounded authorized list; global absence is not proven.");
      return found;
    }
    const query = new URLSearchParams();
    if (option(args, "cursor")) query.set("cursor", option(args, "cursor")!);
    if (option(args, "turn-cursor")) query.set("turnCursor", option(args, "turn-cursor")!);
    if (limit) query.set("limit", limit);
    const read = await client.get(`${prefix}/${definition.path}/${objectId}${selected ? `/${selected}` : ""}${query.size ? `?${query}` : ""}`);
    // A Run read carries what its Turn actually reported next to the configured profile, in the same words the workbench uses ("未记录" when nothing was observed).
    if (kind === "run" && !selected && record(read)) return { ...record(read)!, actualView: describeRunActual(record(read) as never) };
    return read;
  }
  throw new UsageError("Unknown command; use help.");
}

export async function runCli(args: string[], env: Environment = process.env, io: IO = { stdout: text => process.stdout.write(text), stderr: text => process.stderr.write(text) }): Promise<number> {
  try { const result = await dispatch(parse(args), env, io); io.stdout(JSON.stringify(result) + "\n"); return record(result)?.status === "partial" ? 4 : 0; }
  catch (error) {
    const invalid = (error instanceof MachineCommandError && error.code === "INVALID_INPUT") || error instanceof UsageError || error instanceof RequestInputError || error instanceof MessageBodyError || record(error)?.name === "ZodError" || error instanceof SyntaxError || error instanceof TypeError ||
      error instanceof CliApiError && error.status === 0 && !error.unconfirmed && error.code.startsWith("INVALID_");
    const code = invalid ? "INVALID_INPUT" : error instanceof CliApiError || error instanceof ReceiptError || error instanceof MaterialError || error instanceof IdentityFileError || error instanceof MachineCommandError ? error.code : "LOCAL_IO_ERROR";
    const payload = error instanceof CliApiError ? { code, status: error.status, message: error.message, data: error.data }
      : error instanceof ReceiptError ? { code, message: error.message, data: error.data }
      : error instanceof MaterialError || error instanceof MessageBodyError || error instanceof IdentityFileError || error instanceof MachineCommandError ? { code, message: error.message }
      : { code, message: invalid ? error instanceof UsageError || error instanceof RequestInputError ? error.message : "Input does not match CLI/schema; use help or command schema TYPE."
        : record(error)?.code === "ENOENT" ? "The input file or export parent directory is missing; preserve the requested path and create the parent before exporting."
        : "Local operation failed; preserve input and inspect the requested file/state path." };
    io.stderr(JSON.stringify({ error: payload }) + "\n");
    return invalid ? 2 : code === "RESULT_UNCONFIRMED" ? 3 : 1;
  }
}

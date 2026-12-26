// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeLocalBusyError, RuntimeServerError, RuntimeUnknownError } from "@evoloop/adapter-codex-app-server";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgSessionMedia } from "@evoloop/adapter-postgres/chat-media";
import { PgDirectInputs } from "@evoloop/adapter-postgres/direct-input";
import type { Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { SessionObservationService } from "@evoloop/core/session-observation";
import { TimelineEnricher } from "../../apps/coordinator/src/chat-media/enrich.js";
import { MediaFiles } from "../../apps/coordinator/src/chat-media/files.js";
import { SessionMediaService } from "../../apps/coordinator/src/chat-media/media.js";
import { DirectInputService } from "../../apps/coordinator/src/direct-input/service.js";
import { SeatService, type SeatServiceDeps } from "../../apps/coordinator/src/seats/service.js";
import { SessionMessagePump } from "../../apps/coordinator/src/session-messages/pump.js";
import { SessionTimelineService } from "../../apps/coordinator/src/session-timeline/index.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

/**
 * Pictures and files said to a seat, over the real seats, interjections, queue, media store and PostgreSQL. Only the engine is
 * scripted: it keeps what it was really handed, so each test looks at that and not at what the service says of itself.
 */
const database = process.env.TEST_DATABASE_URL!;
const schema = `el_seat_media_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const projectId = randomUUID(), roleId = fixtureRoleId("seat-media");
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], identityKind: "human" };
const now = () => new Date().toISOString();
let root = "";

type Handed = { how: "start" | "steer"; sessionId: string; text: string; images: string[]; extras: number };
const engine = {
  handed: [] as Handed[], blind: new Set<string>(), refuseSteer: false, loseAnswer: false, busyStarts: 0,
  turns: new Map<string, Array<{ id: string; status: string; completedAtUtc: string | null }>>(),
  of: (sessionId: string) => engine.handed.filter(value => value.sessionId === sessionId),
};
const runtime = {
  isReady: () => true, registerBinding: async () => {},
  capabilitiesFor: (binding: RuntimeBinding) => ({ provider: engine.blind.has(binding.sessionId) ? "claude" : "codex",
    delivery: { midTurnInput: true, idleTurnStart: true, imageInput: !engine.blind.has(binding.sessionId) } }),
  qualifyConversationThread: async (binding: RuntimeBinding) => engine.turns.get(binding.sessionId)?.some(turn => turn.status === "inProgress")
    ? { available: false, reason: "Owned native Thread is active", fingerprint: null } : { available: true, reason: "ready", fingerprint: "a".repeat(64) },
  startConversationTurn: async (binding: RuntimeBinding, text: string, _operationId: string, ...extra: Array<{ images?: string[] }>) => {
    if (engine.busyStarts > 0) { engine.busyStarts--; throw new RuntimeLocalBusyError("turn/start", "another send is under way"); }
    const turn = { id: `turn-${randomUUID()}`, status: "inProgress", completedAtUtc: null };
    engine.turns.set(binding.sessionId, [turn, ...engine.turns.get(binding.sessionId) ?? []]);
    engine.handed.push({ how: "start", sessionId: binding.sessionId, text, images: extra[0]?.images ?? [], extras: extra.length });
    return turn;
  },
  steerTurn: async (binding: RuntimeBinding, turnId: string, text: string, _inputId: string, extra?: { images?: string[] }) => {
    if (engine.refuseSteer) throw new RuntimeServerError("turn/steer", 9, -32600, "no active turn to steer");
    engine.handed.push({ how: "steer", sessionId: binding.sessionId, text, images: extra?.images ?? [], extras: 1 });
    if (engine.loseAnswer) throw new RuntimeUnknownError("turn/steer", null, "the connection closed before the answer");
    return { turnId, itemId: null };
  },
  listTurns: async (binding: RuntimeBinding) => ({ data: engine.turns.get(binding.sessionId) ?? [], nextCursor: null }),
  listItems: async () => ({ data: [], nextCursor: null }),
};

const bindingOf = (sessionId: string): RuntimeBinding => ({ projectId, sessionId, roleId, cwd: "/tmp/seat-media", authorizationScope: "project",
  nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`, owner: "evoloop-codex-app-server",
  resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access", approvalPolicy: "never" } } as RuntimeBinding);
const grantFor = (sessionId: string) => ({ projectId, sessionId, senderActorId: "owner", receiverRoleId: roleId, receiverActorId: "agent",
  cwd: "/tmp/seat-media", enabled: true, canSteer: true, canStart: true });

/** One coordinator process: everything a restart loses is made again by calling this again. */
function coordinator() {
  const media = new SessionMediaService({ store: new PgSessionMedia(pool), files: new MediaFiles(root), uow, canWrite: () => true });
  const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") }, communicationCheck: async () => {},
    memberRegistered: async () => true, sessionLineBusinessActor: async () => "agent" });
  const direct = new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime as never, canWrite: () => true,
    bindingFor: async (_project, sessionId) => bindingOf(sessionId),
    admission: async (_principal, _project, sessionId) => ({ binding: bindingOf(sessionId), grant: grantFor(sessionId) }),
    attachments: { check: media.checkInputs.bind(media), place: media.placeInputs.bind(media),
      idsOf: media.inputAttachmentIds.bind(media), consumed: media.consumed.bind(media) } });
  const messages = new SessionMessageService({ uow, clock: { now }, ids: { next: randomUUID },
    grantFor: async (_item: unknown, session: RuntimeSessionRecord) => grantFor(session.id) } as unknown as ConstructorParameters<typeof SessionMessageService>[0]);
  const failures: Array<{ error: unknown; messageId?: string | undefined }> = [];
  const pump = new SessionMessagePump({ service: messages, runtime: () => runtime as never, projects: async () => [projectId], canStart: async () => true,
    canWrite: () => true, pollIntervalMs: 1000, onError: (error, message) => { failures.push({ error, messageId: message?.id }); }, attachments: () => media } as ConstructorParameters<typeof SessionMessagePump>[0]);
  const seats = new SeatService({ uow, directInput: direct, canWrite: () => true, now, posted: () => {}, authority: async () => null, revision: async () => "same",
    execute: (principal: Principal, command: unknown, guard: unknown) => workflow.execute(principal, command as never, [], undefined, guard as never, true, false),
    grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false, sessionMessages: { grants: [] } }),
    identities: async () => [{ token: "t".repeat(40), actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], identityKind: "human" }],
    signer: async () => "agent", takesImages: (session: RuntimeSessionRecord) => !engine.blind.has(session.id) } as unknown as SeatServiceDeps);
  /** Everything the queue can send now is sent; an error of the pump itself is an error of the test. */
  const deliver = async () => { for (let time = 0; time < 3; time++) await pump.tick(); assert.deepEqual(failures, []); };
  return { media, direct, messages, seats, deliver, failures };
}
let service: ReturnType<typeof coordinator>;

async function session(blind = false) {
  const id = randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/seat-media','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, id, roleId, `thread-${id}`, `native-${id}`, randomUUID()]);
  if (blind) engine.blind.add(id);
  return id;
}
async function seatWith(sessionId: string) {
  const seatId = randomUUID();
  await service.seats.register(owner, projectId, { operationId: randomUUID(), seatId, roleId, name: `seat-${seatId.slice(0, 8)}`, sessionId, reason: "test" });
  return seatId;
}
const change = (seatId: string, sessionId: string, expectedSeq = 1) =>
  service.seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId, expectedSeq, reason: "the next one takes over" });
let shade = 0;
const png = (width = 4, height = 3) => {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8); bytes.write("IHDR", 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20); bytes.writeUInt32BE(++shade, 34);
  return bytes;
};
const upload = async (sessionId: string, name: string, bytes = png()) => ({ bytes,
  id: (await service.media.upload(owner, projectId, sessionId, { name, dataBase64: bytes.toString("base64") })).id });
type Words = { operationId: string; messageId: string; content: string; whenBusy: "interject" | "queue"; attachmentIds?: string[] };
const words = (content: string, attachmentIds?: string[], whenBusy: Words["whenBusy"] = "interject"): Words =>
  ({ operationId: randomUUID(), messageId: randomUUID(), content, whenBusy, ...(attachmentIds ? { attachmentIds } : {}) });
const send = (seatId: string, value: Words) => service.seats.send(owner, projectId, seatId, value);
const reading = (seatId: string, messageId: string) => service.seats.message(owner, projectId, seatId, messageId);
const attached = (value: unknown) => ((value as { attachments?: Array<{ name: string }> }).attachments ?? []).map(item => item.name);
/** The bytes behind the paths the engine was handed. */
const seen = async (paths: string[]) => (await Promise.all(paths.map(path => readFile(path)))).map(bytes => bytes.toString("hex"));
const hex = (...items: Array<{ bytes: Buffer }>) => items.map(item => item.bytes.toString("hex"));

async function end(sessionId: string, messageId: string, turnId: string) {
  const at = now();
  engine.turns.set(sessionId, engine.turns.get(sessionId)!.map(turn => turn.id === turnId ? { ...turn, status: "completed", completedAtUtc: at } : turn));
  await service.messages.settle(projectId, messageId, { id: turnId, status: "completed", completedAtUtc: at } as Parameters<SessionMessageService["settle"]>[2], "done");
}
/** A message whose Turn is under way in the engine too. */
async function running(sessionId: string) {
  const messageId = randomUUID(), turnId = `turn-${messageId}`;
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','long work','processing',1,now() - interval '1 minute',now() - interval '1 second')`, [projectId, messageId, randomUUID(), sessionId]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now() - interval '1 second',now() - interval '1 second')`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), turnId, "a".repeat(64)]);
  engine.turns.set(sessionId, [{ id: turnId, status: "inProgress", completedAtUtc: null }]);
  return { messageId, turnId, end: () => end(sessionId, messageId, turnId) };
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "seat-media-"));
  await migrate(database, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'seat media',now())", [projectId]);
  await seedFixtureRole(pool, projectId, roleId);
  service = coordinator();
});
after(async () => {
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await pool.end();
  await rm(root, { recursive: true, force: true });
});

test("words said into a running Turn take their picture and file along, and are read back with them", async () => {
  const a = await session(), seatId = await seatWith(a);
  await running(a);
  const picture = await upload(a, "screen.png"), note = await upload(a, "log.txt", Buffer.from("line one"));
  const value = words("look at this", [picture.id, note.id]);
  const said = await send(seatId, value);
  assert.deepEqual([said.state, said.delivery], ["sent", "interjected"]);
  const [handed, ...more] = engine.of(a);
  assert.equal(more.length, 0);
  assert.equal(handed!.how, "steer");
  assert.deepEqual(await seen(handed!.images), hex(picture));
  const placed = /\[附件 log\.txt 已放在 (.+)\]$/.exec(handed!.text)?.[1];
  assert.ok(placed, handed!.text);
  assert.equal(await readFile(placed, "utf8"), "line one");
  const read = await reading(seatId, value.messageId) as unknown as { attachments: Array<Record<string, unknown>> };
  assert.deepEqual(read.attachments.map(item => [item.mediaId, item.name, item.kind, item.byteSize, item.hasThumbnail, item.sessionId]),
    [[picture.id, "screen.png", "image", 40, false, a], [note.id, "log.txt", "file", 8, false, a]]);
});

test("words to an idle Session start its Turn with their picture; words without one go exactly as before", async () => {
  const a = await session(), seatId = await seatWith(a);
  const one = await upload(a, "one.png"), two = await upload(a, "two.png");
  // Named the other way round: the engine has them in the order they were uploaded.
  await send(seatId, words("compare them", [two.id, one.id]));
  await service.deliver();
  const [handed, ...more] = engine.of(a);
  assert.equal(more.length, 0);
  assert.equal(handed!.how, "start");
  assert.match(handed!.text, /compare them$/);
  assert.deepEqual(await seen(handed!.images), hex(one, two));

  const b = await session(), plain = await seatWith(b);
  const said = await send(plain, words("no picture"));
  assert.equal("attachments" in said, false);
  await service.deliver();
  assert.deepEqual([engine.of(b)[0]!.images, engine.of(b)[0]!.extras], [[], 0], "nothing is handed over that was not there before");
  assert.match(engine.of(b)[0]!.text, /no picture$/);
});

test("a start the adapter had no room for is made again with its picture", async () => {
  const a = await session(), seatId = await seatWith(a), picture = await upload(a, "again.png");
  engine.busyStarts = 1;
  await send(seatId, words("one moment", [picture.id]));
  await service.deliver();
  assert.deepEqual([engine.busyStarts, engine.of(a).length], [0, 1]);
  assert.deepEqual(await seen(engine.of(a)[0]!.images), hex(picture));
});

test("words that wait their turn still have their picture then, also after a restart", async () => {
  const a = await session(), seatId = await seatWith(a), busy = await running(a);
  const picture = await upload(a, "later.png");
  const said = await send(seatId, words("when you are done", [picture.id], "queue"));
  assert.equal(said.waiting?.code, "SESSION_BUSY");
  await service.deliver();
  assert.equal(engine.of(a).length, 0);
  service = coordinator();
  await busy.end();
  await service.deliver();
  assert.deepEqual(engine.of(a).map(value => value.how), ["start"]);
  assert.deepEqual(await seen(engine.of(a)[0]!.images), hex(picture));
});

test("an interjection the engine refuses waits in the queue with its picture, and goes once", async () => {
  const a = await session(), seatId = await seatWith(a), busy = await running(a);
  const picture = await upload(a, "refused.png"), value = words("just too late", [picture.id]);
  engine.refuseSteer = true;
  try { assert.deepEqual([(await send(seatId, value)).delivery, engine.of(a).length], ["posted", 0]); }
  finally { engine.refuseSteer = false; }
  assert.deepEqual(attached(await reading(seatId, value.messageId)), ["refused.png"]);
  await busy.end();
  await service.deliver();
  assert.deepEqual(engine.of(a).map(handed => handed.how), ["start"]);
  assert.deepEqual(await seen(engine.of(a)[0]!.images), hex(picture));
});

test("a direct input that came too late for its Turn is queued with its picture", async () => {
  const a = await session();
  await seatWith(a);
  const busy = await running(a), picture = await upload(a, "stale.png");
  const receipt = await service.direct.submit(owner, projectId, a, { inputId: randomUUID(), operationId: randomUUID(), content: "to the Turn before",
    expectedTurnId: "turn-that-ended", attachmentIds: [picture.id] });
  assert.ok(receipt.queuedMessageId);
  await busy.end();
  await service.deliver();
  assert.deepEqual(await seen(engine.of(a)[0]!.images), hex(picture));
});

test("a queued message said early takes its picture along", async () => {
  const a = await session(), seatId = await seatWith(a), busy = await running(a);
  const picture = await upload(a, "early.png"), other = await upload(a, "other.png");
  const said = await send(seatId, words("now after all", [picture.id], "queue"));
  const command = { inputId: randomUUID(), operationId: randomUUID(), content: "now after all", expectedTurnId: busy.turnId, fromMessageId: said.sessionMessageId! };
  await assert.rejects(service.direct.submit(owner, projectId, a, { ...command, attachmentIds: [other.id] }), { code: "INTERJECT_SOURCE_INVALID" });
  const receipt = await service.direct.submit(owner, projectId, a, command);
  assert.equal(receipt.state, "accepted");
  assert.deepEqual(engine.of(a).map(value => value.how), ["steer"]);
  assert.deepEqual(await seen(engine.of(a)[0]!.images), hex(picture));
  assert.equal((await service.direct.submit(owner, projectId, a, command)).state, "accepted", "the same request again is the same input");
  assert.equal(engine.of(a).length, 1);
});

test("the picture follows its words into the Session that takes over, queued or kept, and nobody sends anything again", async () => {
  const a = await session(), b = await session(), seatId = await seatWith(a);
  await running(a);
  const queuedPicture = await upload(a, "queued.png"), queued = words("queued ones", [queuedPicture.id], "queue");
  await send(seatId, queued);
  await change(seatId, b);
  await service.deliver();
  assert.deepEqual(await seen(engine.of(b)[0]!.images), hex(queuedPicture));
  const read = await reading(seatId, queued.messageId) as unknown as { attachments: Array<{ sessionId: string; mediaId: string }> };
  assert.equal(read.attachments[0]!.sessionId, b, "its picture is read from the Session the words are in");
  assert.deepEqual((await service.media.bytes(owner, projectId, b, read.attachments[0]!.mediaId, "original")).bytes, queuedPicture.bytes);

  const c = await session(), d = await session(), other = await seatWith(c);
  const keptPicture = await upload(c, "kept.png"), kept = words("kept ones", [keptPicture.id]);
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId, c]);
  assert.equal((await send(other, kept)).held?.code, "SESSION_CLOSED");
  service = coordinator();
  await change(other, d);
  assert.deepEqual(attached(await send(other, kept)), ["kept.png"], "the request as it was first made still finds its words");
  await service.deliver();
  assert.equal(engine.of(d).length, 1);
  assert.deepEqual(await seen(engine.of(d)[0]!.images), hex(keptPicture));
  assert.equal((await pool.query("SELECT count(DISTINCT storage_key)::int AS n FROM session_media WHERE project_id=$1 AND name='kept.png'", [projectId])).rows[0].n, 1,
    "the bytes are stored once");
});

test("the same request with another picture is a conflict, like other words; with the same ones it is the same request", async () => {
  const a = await session(), seatId = await seatWith(a);
  await running(a);
  const one = await upload(a, "one.png"), two = await upload(a, "two.png"), value = words("these two", [one.id, two.id], "queue");
  await send(seatId, value);
  assert.equal((await send(seatId, { ...value, attachmentIds: [two.id.toUpperCase(), one.id] })).state, "sent");
  for (const attachmentIds of [[one.id], [], undefined, [one.id, randomUUID()]])
    await assert.rejects(send(seatId, { ...value, attachmentIds } as Words), { code: "SEAT_MESSAGE_CONFLICT" });
  const plain = words("nothing with it", undefined, "queue");
  await send(seatId, plain);
  await assert.rejects(send(seatId, { ...plain, attachmentIds: [one.id] }), { code: "SEAT_MESSAGE_CONFLICT" });
});

test("a picture that is gone stops its words, says which one, and holds up nobody else", async () => {
  const a = await session(), seatId = await seatWith(a), busy = await running(a);
  const picture = await upload(a, "gone.png"), kept = await upload(a, "here.png"), value = words("look here", [kept.id, picture.id], "queue");
  await send(seatId, value);
  await send(seatId, words("and this one", undefined, "queue"));
  await rm(join(root, projectId, picture.id));
  await busy.end();
  await service.deliver();
  assert.deepEqual(engine.of(a).map(handed => /and this one$/.test(handed.text)), [true], "the words never go without their picture");
  const waiting = (await reading(seatId, value.messageId)).waiting;
  assert.equal(waiting?.code, "MEDIA_NOT_STORED");
  assert.match(waiting!.reason, /gone\.png/);
  assert.doesNotMatch(waiting!.reason, /here\.png|MEDIA_NOT_STORED/);
  // Said into a running Turn, and found out before the engine has it: the words wait and say the same.
  const b = await session(), other = await seatWith(b), inTurn = await running(b), lost = await upload(b, "lost.png"), said = words("into the Turn", [lost.id]);
  await rm(join(root, projectId, lost.id));
  await send(other, said);
  await inTurn.end();
  await service.deliver();
  assert.equal(engine.of(b).length, 0);
  assert.match((await reading(other, said.messageId)).waiting!.reason, /lost\.png/);
  // Before anything is saved it is simply refused.
  const elsewhere = await upload(await session(), "elsewhere.png"), count = async () => (await pool.query("SELECT count(*)::int AS n FROM agent_seat_message")).rows[0].n;
  const before = await count();
  await assert.rejects(send(seatId, words("not of this Session", [elsewhere.id])), { code: "NOT_FOUND" });
  await pool.query("UPDATE session_media SET state='skipped',storage_key=NULL,reason='已清理' WHERE project_id=$1 AND media_id=$2", [projectId, kept.id]);
  await assert.rejects(send(seatId, words("cleaned meanwhile", [kept.id])), (error: { code?: string; message?: string }) =>
    error.code === "MEDIA_NOT_STORED" && /here\.png/.test(error.message ?? ""));
  assert.equal(await count(), before);
});

test("a file that cannot be read stops its words and says so, holds up nobody else, and goes once it can be read", async () => {
  const a = await session(), seatId = await seatWith(a), busy = await running(a);
  const log = await upload(a, "log.txt", Buffer.from("all of it")), shot = await upload(a, "shot.png");
  const first = words("read this", [log.id], "queue"), second = words("see this", [shot.id], "queue");
  const plain = words("and this one", undefined, "queue");
  for (const value of [first, second, plain]) await send(seatId, value);
  for (const item of [log, shot]) await chmod(join(root, projectId, item.id), 0);
  await busy.end();
  await service.deliver().catch(() => undefined);
  assert.deepEqual(engine.of(a).map(handed => /and this one$/.test(handed.text)), [true]);
  // The Turn of the third runs now, and the others are looked at again: they are not waiting for it.
  await service.deliver().catch(() => undefined);
  for (const [value, name] of [[first, /log\.txt/], [second, /shot\.png/]] as const) {
    const waiting = (await reading(seatId, value.messageId)).waiting;
    assert.deepEqual([waiting?.code, name.test(waiting!.reason)], ["MEDIA_NOT_STORED", true]);
    assert.doesNotMatch(waiting!.reason, /EACCES|\//);
  }
  assert.deepEqual(service.failures.map(({ error, messageId }) => [(error as { code?: string }).code, messageId]), [["EACCES", first.messageId], ["EACCES", second.messageId]],
    "the log has what the file system said, once for each, and of which message");
  service.failures.length = 0;
  for (const item of [log, shot]) await chmod(join(root, projectId, item.id), 0o600);
  await end(a, plain.messageId, engine.turns.get(a)![0]!.id);
  await service.deliver();
  assert.match(engine.of(a)[1]!.text, /read this\n\n\[附件 log\.txt 已放在 .+\]$/);
});

test("a copy that broke off half way is made again: the engine never gets half a file", async () => {
  const a = await session(), seatId = await seatWith(a);
  await running(a);
  const log = await upload(a, "log.txt", Buffer.from("line one\nline two")), copies = join(root, projectId, "attachments", a, log.id);
  await mkdir(copies, { recursive: true });
  await writeFile(join(copies, "log.txt"), "lin");
  assert.equal((await send(seatId, words("the whole log", [log.id]))).delivery, "interjected");
  const placed = /\[附件 log\.txt 已放在 (.+)\]$/.exec(engine.of(a)[0]!.text)![1]!;
  assert.equal(await readFile(placed, "utf8"), "line one\nline two");
});

test("words kept for their picture do not hold up what the same person says next", async () => {
  const sees = await session(), blind = await session(true), seatId = await seatWith(sees);
  await running(sees);
  const picture = await upload(sees, "plan.png"), kept = words("look at the plan", [picture.id], "queue"), next = words("and start with the first", undefined, "queue");
  await send(seatId, kept);
  await send(seatId, next);
  await change(seatId, blind);
  await service.seats.deliverHeld(projectId);
  await service.deliver();
  assert.deepEqual((await Promise.all([kept, next].map(value => reading(seatId, value.messageId)))).map(value => [value.state, value.held?.code]),
    [["held", "IMAGE_INPUT_UNSUPPORTED"], ["sent", undefined]]);
  assert.match(engine.of(blind)[0]!.text, /and start with the first$/);
  assert.equal((await send(seatId, words("one more thing"))).state, "sent");
});

test("a picture whose Turn has it, but whose answer was lost, is not swept as never used", async () => {
  const a = await session(), seatId = await seatWith(a), { turnId } = await running(a), picture = await upload(a, "seen.png"), value = words("have a look", [picture.id]);
  engine.loseAnswer = true;
  try { await send(seatId, value); } finally { engine.loseAnswer = false; }
  assert.deepEqual([engine.of(a).length, (await reading(seatId, value.messageId)).unconfirmed?.code], [1, "DELIVERY_UNCONFIRMED"]);
  await new PgDirectInputs(pool).accept(projectId, value.messageId, turnId, null);
  await pool.query("UPDATE session_media SET created_at=now() - interval '30 days' WHERE project_id=$1 AND media_id=$2", [projectId, picture.id]);
  await service.media.sweep(90, 7);
  assert.equal((await pool.query("SELECT state FROM session_media WHERE project_id=$1 AND media_id=$2", [projectId, picture.id])).rows[0].state, "stored");
});

test("an engine that takes no pictures: refused at once with nothing saved, a file still goes, and the seat says so", async () => {
  const a = await session(true), b = await session(), c = await session(true), seatId = await seatWith(a);
  assert.equal((await service.seats.detail(owner, projectId, seatId, { limit: 1 })).seat.takesImages, false);
  const picture = await upload(a, "unseen.png"), note = await upload(a, "note.txt", Buffer.from("plain"));
  const refused = words("can you see it", [picture.id, note.id]);
  await assert.rejects(send(seatId, refused), { code: "IMAGE_INPUT_UNSUPPORTED" });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM agent_seat_message WHERE project_id=$1 AND message_id=$2", [projectId, refused.messageId])).rows[0].n, 0);
  assert.deepEqual(await service.media.inputAttachmentIds(projectId, refused.messageId), []);
  await send(seatId, words("then the file", [note.id]));
  await service.deliver();
  assert.match(engine.of(a)[0]!.text, /then the file\n\n\[附件 note\.txt 已放在 .+\]$/);

  // Said to one that sees, then the seat goes to one that does not: they wait there and say why, and go on with the next that sees.
  const other = await seatWith(b), busy = await running(b);
  assert.equal((await service.seats.detail(owner, projectId, other, { limit: 1 })).seat.takesImages, true);
  const moving = await upload(b, "moving.png"), value = words("take it with you", [moving.id], "queue");
  await send(other, value);
  await change(other, c);
  await service.deliver();
  const held = await reading(other, value.messageId);
  assert.deepEqual([held.state, held.held?.code, engine.of(c).length], ["held", "IMAGE_INPUT_UNSUPPORTED", 0]);
  for (const text of [held.held!.reason, ...held.held!.actions]) assert.match(text, /^[^A-Za-z]*$/);
  await busy.end();
  await change(other, b, 2);
  await service.deliver();
  assert.deepEqual(await seen(engine.of(b)[0]!.images), hex(moving));
});

test("the sweep leaves what unsent words carry, and takes it once they are withdrawn", async () => {
  const a = await session(), b = await session(), seatId = await seatWith(a), other = await seatWith(b);
  await running(a);
  const waiting = await upload(a, "waiting.png"), kept = await upload(b, "kept-long.png"), unused = await upload(a, "unused.png");
  const queued = words("whenever", [waiting.id], "queue"), held = words("once it is open", [kept.id]);
  await send(seatId, queued);
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId, b]);
  assert.equal((await send(other, held)).state, "held");
  await pool.query("UPDATE session_media SET created_at=now() - interval '30 days' WHERE project_id=$1 AND media_id=ANY($2::uuid[])", [projectId, [waiting.id, kept.id, unused.id]]);
  const states = async () => (await pool.query("SELECT media_id,state FROM session_media WHERE project_id=$1 AND media_id=ANY($2::uuid[])",
    [projectId, [waiting.id, kept.id, unused.id]])).rows.reduce((all, row) => ({ ...all, [row.media_id]: row.state }), {} as Record<string, string>);
  await service.media.sweep(90, 7);
  assert.deepEqual(await states(), { [waiting.id]: "stored", [kept.id]: "stored", [unused.id]: "skipped" });
  await service.seats.cancel(owner, projectId, other, held.messageId, { expectedVersion: (await reading(other, held.messageId)).version });
  await service.media.sweep(90, 7);
  assert.deepEqual(await states(), { [waiting.id]: "stored", [kept.id]: "skipped", [unused.id]: "skipped" });
});

test("the Session's timeline shows the pictures with the words that carry them, and with no others", async () => {
  const a = await session(), seatId = await seatWith(a);
  await running(a);
  const picture = await upload(a, "shown.png");
  await send(seatId, words("with a picture", [picture.id], "queue"));
  await send(seatId, words("without", undefined, "queue"));
  const timeline = new SessionTimelineService({ uow, observation: new SessionObservationService({ uow }), directInputs: new PgDirectInputs(pool),
    enrich: new TimelineEnricher({ media: service.media }) });
  try {
    const page = await timeline.page(owner, projectId, `owned:${a}`, { limit: 20 });
    const by = (body: string) => page.pending.find(entry => entry.body === body)!;
    assert.deepEqual(by("with a picture").media?.map(item => [item.mediaId, item.name, item.byteSize]), [[picture.id, "shown.png", 40]]);
    assert.equal(by("without").media, undefined);
  } finally { timeline.close(); }
});

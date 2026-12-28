// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// Nobody but its opener finds an own Session. Every route the running service registers is asked, so a new one is checked too:
// the ID of an own Session, of its seat or of a message in it must be answered word for word as an ID nothing has, and no list,
// count or live stream may carry one. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { as, at, ok, origin, over, owner, projectId, restart, rows, routes, serviceLog, tokens, until, wait } from "./own-session-harness.js";

/** Words nobody else in this service says. */
const SECRET = "暗号蓝鲸";
const OTHERS = ["leader", "other", "requirements", "seat"] as const;
type Real = Record<"session" | "seat" | "message" | "word" | "own" | "attachment" | "role" | "asked" | "sent", string> & { question?: string };

/**
 * One request, read to its end: two answers cut short, or a service that could answer neither, would pass for the same. So no answer within 30 seconds, and
 * one that says the service failed, is an error. A stream has no end and is read for a moment.
 */
async function ask(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
  const stop = new AbortController();
  let status = 0, text = "", heard = false, timer = setTimeout(() => stop.abort(new Error("no answer within 30 seconds")), 30_000);
  try {
    const reply = await fetch(origin + path, { method, signal: stop.signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) } });
    status = reply.status;
    if (reply.headers.get("content-type")?.startsWith("text/event-stream")) { clearTimeout(timer); timer = setTimeout(() => { heard = true; stop.abort(); }, 700); }
    for await (const chunk of reply.body ?? []) text += Buffer.from(chunk).toString("utf8");
    if (status >= 500) throw new Error(`answered ${status} ${text.slice(0, 160)}`);
  } catch (error: any) { if (!heard) throw new Error(`${method} ${path}: ${error.message} ${error.cause?.code ?? ""}`.trim(), { cause: error }); }
  finally { clearTimeout(timer); }
  return { status, text };
}
/** What differs from one request to the next whatever is asked for: moments, and the numbers of this request. */
const steady = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "T").replace(/"availableBytes":\d+/g, "").replace(/"(requestId|reqId|traceId|instanceId)":"[^"]*"/g, "");

/** A stream that stays open: everything it has sent so far. */
async function listen(token: string, path: string): Promise<{ text(): string; close(): void }> {
  const stop = new AbortController();
  const reply = await fetch(origin + path, { signal: stop.signal, headers: { authorization: `Bearer ${token}` } });
  assert.equal(reply.status, 200, path);
  let text = "";
  void (async () => { try { for await (const chunk of reply.body!) text += Buffer.from(chunk).toString("utf8"); } catch { /* closed */ } })();
  return { text: () => text, close: () => stop.abort() };
}

/** Each query parameter that could name an own Session, and which of its IDs would go in it. */
const QUERIES: Array<[string, Array<keyof Real>]> = [["q", ["session", "seat", "message", "word", "own"]], ["query", ["session"]], ["sessionId", ["session"]],
  ["seatId", ["seat"]], ["messageId", ["message", "word"]], ["runId", ["session"]], ["turnId", ["session"]], ["key", ["session"]]];
const forms = (id: string) => [id, id.slice(0, 8), id.replaceAll("-", "")];

/** Every address the service registers, asked by everybody else about the own Session and about IDs nothing has: all of them at once, each one question after the other. */
async function walk(real: Real, state: string): Promise<void> {
  const failures: string[] = [], fail = (what: string) => { if (failures.length < 60) failures.push(what); };
  const secrets = [SECRET, real.session, real.seat, real.message, real.word, real.own, real.asked, ...real.question ? [real.question, "设置页的搜索框"] : []];
  // Every address. Some lists only answer with a window of days.
  const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
  const needs: Record<string, string> = { "/api/projects/:projectId/runtime/usage": `?from=${day(-2)}&to=${day(1)}` };
  const usage = await ok(`/runtime/usage${needs["/api/projects/:projectId/runtime/usage"]}`);
  assert.ok(usage.sessions.some((value: any) => value.sessionId === real.session), "the owner's own Session is in its own list of usage");
  // The book of a gateway that knows the thread of the own Session; written once, so that what is answered stays the same.
  if (!existsSync(at("gateway-usage.json"))) {
    const [{ native_thread_id: thread } = {}] = await rows("SELECT native_thread_id FROM runtime_session WHERE session_id=$1", [real.session]);
    writeFileSync(at("gateway.jsonl"), `${JSON.stringify({ t: new Date().toISOString(), provider: "codex", req: "codex/a-model", model: "a-model", served: "a-model", in: 40, out: 2, cache_read: 0, cache_write: 0, ms: 0, status: 200, native_session: thread })}\n`);
    writeFileSync(at("gateway-usage.json"), JSON.stringify({ file: at("gateway.jsonl") }));
  }
  const subscriptions = await ok("/subscriptions/today");
  assert.ok(subscriptions.answeredBy.some((value: any) => value.sessionId === real.session), `the owner is told who answered it: ${JSON.stringify(subscriptions)}`);
  // This configuration names nobody whom the project belongs to, so nobody is told what the rest of the computer used.
  const { status, body } = await as(tokens.other)("/subscriptions/today");
  assert.deepEqual([status, body.providers.map((one: any) => [one.rest, one.inputTokens])], [200, Array.from({ length: 4 }, () => [null, 0])], JSON.stringify(body));
  const roles = (await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1", [projectId])).map(r => r.role_id);
  const fill = (url: string, value: (name: string) => string) => url.replace(":projectId", projectId).replace(/:(\w+)/g, (_, name) => encodeURIComponent(value(name)));
  const compare = async (who: (typeof OTHERS)[number], method: string, realPath: string, fakePath: string, sent: string, fake: string, body?: (id: string) => unknown) => {
    const one = await ask(tokens[who], method, realPath, body?.(sent)), other = await ask(tokens[who], method, fakePath, body?.(fake));
    const expected = steady(other.text.replaceAll(fake, sent));
    if (one.status !== other.status || steady(one.text) !== expected) fail(`${state}: ${who} ${method} ${realPath}\n    real ${one.status} ${one.text.slice(0, 160)}\n    none ${other.status} ${other.text.slice(0, 160)}`);
    for (const secret of secrets) if (secret !== sent && one.text.includes(secret)) fail(`${state}: ${who} ${method} ${realPath} answers with ${secret === SECRET ? "the words" : secret}`);
    if (method === "GET" && one.text.includes(SECRET)) fail(`${state}: ${who} ${method} ${realPath} answers with the words`);
    return { status: one.status, text: steady(one.text) };
  };
  const table = routes().filter(route => route.url.startsWith("/api/") && !route.url.includes("*"));
  assert.ok(table.length > 200, `only ${table.length} routes were written down`);
  // The commands name what they are about in the body.
  const commands: Array<[string, (of: string) => Record<string, unknown>, string]> = [
    ["message to the Session", of => ({ type: "session.message.post", messageId: randomUUID(), target: { kind: "owned", sessionId: of }, content: "插一句" }), real.session],
    ["message to the Session, as a reply to what was asked from it", of => ({ type: "session.message.post", messageId: randomUUID(), target: { kind: "owned", sessionId: of },
      replyToMessageId: real.sent, content: "回你一句" }), real.session],
    ["close the Session", of => ({ type: "runtime.session.close", sessionId: of, expectedVersion: 1, reason: "试验" }), real.session],
    ["stop its message", of => ({ type: "session.message.cancel", messageId: of, expectedVersion: 1 }), real.message],
    ...real.question ? [["answer its question", (of: string) => ({ type: "session.input.reply", inputRequestId: of, expectedVersion: 1, answers: { where: ["页面顶部"] } }), real.question] as
      [string, (of: string) => Record<string, unknown>, string]] : [],
  ];
  await Promise.all(OTHERS.map(async who => {
    for (const { method, url } of table) {
      // The two streams are listened to above.
      if (method === "OPTIONS" || url.endsWith("/stream") || method === "HEAD" && state !== "idle") continue;
      const params = [...url.matchAll(/:(\w+)/g)].map(m => m[1]).filter(name => name !== "projectId");
      const read = method === "GET" || method === "HEAD", body = read ? undefined : () => ({ operationId: randomUUID(), expectedVersion: 1 });
      if (!params.length) {
        // No ID in the address: nothing of it in the answer, and a filter by its ID says no more than one by any other.
        if (read) {
          const answer = await ask(tokens[who], method, fill(url, () => "") + (needs[url] ?? ""));
          for (const secret of secrets) if (answer.text.includes(secret)) fail(`${state}: ${who} ${method} ${url} lists ${secret === SECRET ? "the words" : secret}`);
          // Every query parameter that could name it, with the ID written whole, by its first 8 and without dashes. A route that
          // does not read the parameter refuses it, or answers as it does without: then one try says it all.
          // HEAD runs the handler GET does, and each one costs a connection: the forms are tried with GET only.
          for (const [name, kinds] of method === "GET" ? QUERIES : []) {
            let read = true;
            for (const kind of kinds) for (let form = 0; read && form < 3; form += 1) {
              const fake = randomUUID(), path = fill(url, () => ""), value = (of: string) => encodeURIComponent(`${name === "key" ? "owned:" : ""}${forms(of)[form]}`);
              const got = await compare(who, method, `${path}?${name}=${value(real[kind]!)}`, `${path}?${name}=${value(fake)}`, forms(real[kind]!)[form]!, forms(fake)[form]!);
              read = got.status !== 400 && got.text !== steady(answer.text);
            }
          }
        }
        continue;
      }
      // What is listed under a Role, the own Sessions' Role among them.
      if (method === "GET" && params.length === 1 && /\/roles\/:\w+\//.test(url)) for (const roleId of roles) {
        const answer = await ask(tokens[who], method, fill(url, () => roleId));
        for (const secret of secrets) if (answer.text.includes(secret)) fail(`${state}: ${who} ${method} ${url} of role ${roleId === real.role ? "own" : "team"} lists ${secret === SECRET ? "the words" : secret}`);
      }
      // Not the message the question became: that one is the team's, and anybody of the project reads it (below, without a way back in it).
      for (const kind of (Object.keys(real) as Array<keyof Real>).filter(name => name !== "sent")) {
        // The parameter named after it gets this ID; where none is, every parameter does, whatever it is called.
        const named = params.filter(name => name === `${kind}Id` || kind === "word" && name === "messageId" || kind === "attachment" && name === "mediaId" || name === "key" && kind === "session" || name === "id" && kind === "question" && /session-inputs/.test(url));
        const target = named.length ? named : params, fake = randomUUID(), sent = real[kind]!;
        const path = (of: string) => fill(url, name => name === "key" ? `owned:${target.includes(name) ? of : randomUUID()}` : target.includes(name) ? of
          // Its own seat or Session with it, where the address asks for both.
          : name === "seatId" ? real.seat : name === "sessionId" ? real.session : "00000000-0000-4000-8000-000000000001");
        // With the real one in the other places, both addresses name the own Session, so both must be told there is none.
        await compare(who, method, path(sent), path(fake), sent, fake, body);
      }
    }
    // Words in full: with less the request is refused for its shape, before anybody asks who may.
    for (const [path, words, sent] of [
      [of => `/seats/${of}/messages`, () => ({ operationId: randomUUID(), messageId: randomUUID(), content: "插一句" }), real.seat],
      [of => `/sessions/${of}/direct-inputs`, () => ({ inputId: randomUUID(), operationId: randomUUID(), content: "插一句", expectedTurnId: null }), real.session],
    ] as Array<[(of: string) => string, () => unknown, string]>) {
      const fake = randomUUID(), at_ = (of: string) => `/api/projects/${projectId}${path(of)}`;
      const got = await compare(who, "POST", at_(sent), at_(fake), sent, fake, words);
      if (got.status < 401) fail(`${state}: ${who} POST ${path(":id")} was not refused for who it is: ${got.status} ${got.text.slice(0, 200)}`);
    }
    for (const [what, command, sent] of commands) {
      const fake = randomUUID(), operationId = randomUUID();
      const one = await ask(tokens[who], "POST", "/api/commands", { operationId, projectId, ...command(sent) });
      const other = await ask(tokens[who], "POST", "/api/commands", { operationId: randomUUID(), projectId, ...command(fake) });
      if (one.status !== other.status || steady(one.text.replaceAll(operationId, "op")) !== steady(other.text.replaceAll(fake, sent).replace(/"operationId":"[^"]*"/, '"operationId":"op"')))
        fail(`${state}: ${who} POST /api/commands, ${what}\n    real ${one.status} ${one.text.slice(0, 200)}\n    none ${other.status} ${other.text.slice(0, 200)}`);
    }
  }).map((asked, index) => asked.catch(error => { failures.unshift(`${state}: ${OTHERS[index]} stopped asking at ${error.message}`); })));
  assert.equal(failures.length, 0, failures.join("\n"));
}

/** Somebody of the team with a Session of their own to answer in, who answers a chat group; `requirements` is who they are. */
async function colleague(): Promise<{ seat: string; session: string; role: string }> {
  const seat = randomUUID(), session = randomUUID(), cwd = at("work/colleague"), scope = "team";
  const [lead] = await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1", [projectId]);
  const role = lead!.role_id, config = JSON.parse(readFileSync(at("integrations.json"), "utf8"));
  mkdirSync(cwd);
  config.runtime.grants = ["requirements", owner].map(actorId => ({ projectId, actorId, roleId: role, authorizationScope: scope, cwd, model: "gpt-6-sol" }));
  config.sessionMessages.grants = [{ projectId, sessionId: session, senderActorId: owner, receiverActorId: "requirements", receiverRoleId: role, cwd, enabled: true }];
  config.residentQueue = { enabled: true, roleActors: [{ projectId, roleId: role, actorId: "requirements" }], actionGrants: [] };
  writeFileSync(at("integrations.json"), JSON.stringify(config), { mode: 0o600 });
  await restart();
  const reserved = await ask(tokens.requirements, "POST", "/api/commands", { type: "runtime.session.reserve", projectId, operationId: randomUUID(), sessionId: session, roleId: role,
    cwd, authorizationScope: scope, model: "gpt-6-sol" });
  assert.match(reserved.text, /"applied"/, reserved.text);
  await until("the colleague's Session", () => rows<{ state: string }>("SELECT state FROM runtime_session WHERE session_id=$1", [session]), found => found[0]?.state === "ready");
  await ok("/seats", { operationId: randomUUID(), seatId: seat, roleId: role, name: "同事", sessionId: session, reason: "试验" });
  await rows(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,
      reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
    VALUES($1,$2,'test','c','g','示例群','group','customer',$4,$3,'connector',30,'active',$4,$4,1,now(),now())`, [projectId, randomUUID(), session, owner]);
  return { seat, session, role };
}

test("nobody else finds an own Session: not by any address, not in any list, not on any stream", async t => {
  const them = await colleague();
  const api = `/api/projects/${projectId}`, stream = `${api}/events/stream`;
  // Listening before there is anything to hear, and all the while the owner talks.
  const heard = await Promise.all(OTHERS.map(who => listen(tokens[who], stream))), own = await listen(tokens.owner, stream), board = await listen(tokens.leader, `${api}/work-board/stream`);
  await until("the streams", async () => [...heard, own].map(s => s.text()), all => all.every(text => text.includes("event: ready")));

  const id = randomUUID(), word = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: `改三个文件 ${SECRET}`, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const opened = await over(id), sessionId = opened.sessionId as string, seatId = opened.seatId as string;
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: word, content: `读几个文件 ${SECRET}` });
  await until("said", () => ok(`/session-work/owned%3A${sessionId}/timeline?limit=50`), value => value.entries.filter((e: any) => e.kind === "message").length >= 3);
  await over(id);
  const attachment = await ok(`/sessions/${sessionId}/attachments`, { name: "note.txt", mediaType: "text/plain", dataBase64: Buffer.from(SECRET).toString("base64") }).catch(() => null);
  const [message] = await rows<{ message_id: string }>("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2 AND message_id<>$3 LIMIT 1", [projectId, sessionId, word]);
  const [role] = await rows<{ role_id: string }>("SELECT role_id FROM own_session_role WHERE project_id=$1", [projectId]);
  const askedId = randomUUID();
  const real: Real = { session: sessionId, seat: seatId, message: message!.message_id, word, own: id, attachment: attachment?.id ?? randomUUID(),
    role: role!.role_id, asked: askedId, sent: "" };
  /** What gives it away: any of these in an answer. The Role is every own Session's and names none of them. */
  const secrets = [SECRET, real.session, real.seat, real.message, real.word, real.own, real.asked];

  // The streams: the owner is sent the whole of it, everybody else nothing but the beat.
  await until("the owner's frames", async () => own.text(), text => text.includes(sessionId) && text.includes("event: chat."));
  await wait(1500);
  heard.forEach((s, index) => {
    const frames = s.text().split("\n\n").slice(0, -1).map(frame => /^event: (.*)$/m.exec(frame)?.[1]).filter(Boolean);
    assert.deepEqual([...new Set(frames.filter(kind => kind !== "beat" && kind !== "ready"))], [], `${OTHERS[index]} was sent:\n${s.text().slice(-1500)}`);
  });
  for (const secret of secrets) assert.ok(!board.text().includes(secret), `the scheduling stream carries ${secret}: ${board.text().slice(-800)}`);
  // The beat goes on as ever.
  await until("a beat", async () => heard.map(s => s.text()), all => all.every(text => text.includes("event: beat")));

  // It asks somebody of the team, who takes the question and answers it: they are sent what goes on in their own Session, and nothing of where it came from.
  const until_ = heard.map(s => s.text().length);
  await ok(`/own-sessions/${id}/questions`, { operationId: randomUUID(), id: askedId, seatId: them.seat, text: "改到哪了？" });
  const answered = async () => (await ok(`/own-sessions/${id}/questions`)).questions as any[];
  const [question_] = await until("the answer", answered, found => found[0]?.state === "answered");
  assert.ok(question_.end.text, "it brings what they said");
  const [put] = await rows<{ message_id: string; session_message_id: string; content: string }>("SELECT message_id,session_message_id,content FROM agent_seat_message WHERE project_id=$1 AND seat_id=$2", [projectId, them.seat]);
  assert.equal(put!.content, "改到哪了？");
  real.sent = put!.session_message_id;
  await wait(1500);
  heard.forEach((s, index) => {
    const since = s.text().slice(until_[index]), others = since.split("\n\n").slice(0, -1).filter(frame => !/^event: beat$/m.test(frame) && !frame.includes(them.session) && !frame.includes(them.seat));
    assert.deepEqual(others, [], `${OTHERS[index]} was sent something that is not of the colleague`);
    for (const secret of secrets) assert.ok(!since.includes(secret), `${OTHERS[index]} was sent ${secret}`);
  });
  for (const secret of secrets) assert.ok(!board.text().includes(secret), `the scheduling stream carries ${secret}`);
  // Whatever anybody can read about the question where it went, by every address that takes one of its IDs: no way back is in it.
  const place = (name: string, message: string) => name === "seatId" ? them.seat : name === "sessionId" ? them.session : name === "roleId" ? them.role : name === "key" ? `owned:${them.session}` : message;
  let read = 0;
  for (const { method, url } of routes()) if (method === "GET" && url.startsWith("/api/projects/:projectId/") && /:\w+/.test(url.slice(24)) && !url.includes("*") && !url.endsWith("/stream"))
    for (const messageId of [put!.message_id, put!.session_message_id]) for (const who of OTHERS) {
      const path = url.replace(":projectId", projectId).replace(/:(\w+)/g, (_, name) => encodeURIComponent(place(name, messageId)));
      const answer = await ask(tokens[who], "GET", path);
      if (answer.status === 200 && answer.text.includes("改到哪了？")) read += 1;
      for (const secret of secrets) assert.ok(!answer.text.includes(secret), `${who} reads ${secret === SECRET ? "the words" : secret} at ${path}`);
    }
  assert.ok(read > 4, `the question itself was read only ${read} times: these addresses do not show what the colleague sees`);
  for (const s of [...heard, own, board]) s.close();
  // A reader that was away and comes back from the start is told no more, and the owner is told all of it again.
  for (const who of OTHERS) {
    const again = await ask(tokens[who], "GET", `${stream}?after=0`);
    for (const secret of secrets) assert.ok(!again.text.includes(secret), `replay to ${who} carries ${secret}`);
  }
  assert.ok((await ask(tokens.owner, "GET", `${stream}?after=0`)).text.includes(sessionId));

  await t.test("not while it is idle", () => walk(real, "idle"));

  // Waiting for an answer: the question is the owner's, and no list of things to decide shows it to anybody else.
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: `让我选 ${SECRET}` });
  const asked = await until("the question", () => ok("/decisions-for-me"), value => value.sessionQuestions?.some((q: any) => q.sessionId === sessionId));
  const question = asked.sessionQuestions.find((q: any) => q.sessionId === sessionId);
  for (const who of OTHERS) {
    const theirs = await ask(tokens[who], "GET", `${api}/decisions-for-me`);
    for (const secret of [...secrets, question.id, "设置页的搜索框"]) assert.ok(!theirs.text.includes(secret), `${who} is shown ${secret}: ${theirs.text.slice(0, 600)}`);
  }
  // Found by its owner through the jump box, in every way of writing its ID, and by nobody else.
  for (const form of forms(sessionId)) for (const path of [`/jump?q=${form}`, `/jump/refs?q=${form}`]) {
    assert.ok(JSON.stringify(await ok(path)).includes(sessionId), `the owner does not find it: ${path}`);
    for (const who of OTHERS) assert.ok(!(await ask(tokens[who], "GET", api + path)).text.includes(form === sessionId ? `sessions?session=` : sessionId), `${who} finds it: ${path}`);
  }
  await t.test("not while it waits for an answer", () => walk({ ...real, question: question.id }, "waiting for an answer"));
  await ok("/decisions-for-me");
  const reply = await ask(tokens.owner, "POST", "/api/commands", { type: "session.input.reply", projectId, operationId: randomUUID(), inputRequestId: question.id,
    expectedVersion: question.version, answers: { [question.questions[0].id]: ["页面顶部"] } });
  assert.match(reply.text, /"applied"/, reply.text);
  await over(id);

  // Running: a command that does not end by itself keeps its Turn open.
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: `跑长命令 ${SECRET}` });
  await until("at work", () => ok(`/own-sessions/${id}`), value => value.activity === "working");
  await t.test("not while it runs", async () => {
    await walk(real, "running");
    assert.equal((await ok(`/own-sessions/${id}`)).activity, "working", "it was still running all the while");
  });
  // Nothing anybody tried reached the Session.
  const view = await ok(`/own-sessions/${id}`);
  assert.equal(view.state, "open");
  assert.equal((await ok(`/seats/${seatId}/messages?state=held`)).items?.length ?? 0, 0);
  assert.deepEqual((await answered()).map(value => [value.id, value.state]), [[askedId, "answered"]]);
  const after = await rows<{ content: string }>("SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2", [projectId, sessionId]);
  assert.deepEqual(after.filter(value => !value.content.includes(SECRET)), [], "nobody wrote a word into it");
  assert.deepEqual(await rows("SELECT actor_id FROM session_direct_input WHERE project_id=$1 AND session_id=$2 AND actor_id<>$3", [projectId, sessionId, owner]), [], "nor straight into a Turn");
  assert.deepEqual(await rows("SELECT sender_actor_id FROM agent_seat_message WHERE project_id=$1 AND seat_id=$2 AND sender_actor_id<>$3", [projectId, seatId, owner]), [], "nor to its seat");
  assert.equal((await rows("SELECT 1 FROM session_media WHERE project_id=$1 AND session_id=$2 AND actor_id<>'项目所有者' AND actor_id IS NOT NULL", [projectId, sessionId]).catch(() => [])).length, 0, serviceLog().slice(-500));
});

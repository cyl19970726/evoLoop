// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// Nobody but its opener finds an own Session. Every route the running service registers is asked, so a new one is checked too:
// the ID of an own Session, of its seat or of a message in it must be answered word for word as an ID nothing has, and no list,
// count or live stream may carry one. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { as, ok, origin, projectId, rows, routes, serviceLog, tokens, until, wait } from "./own-session-harness.js";

/** Words nobody else in this service says. */
const SECRET = "暗号蓝鲸";
const OTHERS = ["leader", "other", "requirements", "seat"] as const;
type Real = Record<"session" | "seat" | "message" | "word" | "own" | "attachment" | "role" | "asked", string> & { question?: string };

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
      for (const kind of Object.keys(real) as Array<keyof Real>) {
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

test("nobody else finds an own Session: not by any address, not in any list, not on any stream", async t => {
  const api = `/api/projects/${projectId}`, stream = `${api}/events/stream`;
  // Listening before there is anything to hear, and all the while the owner talks.
  const heard = await Promise.all(OTHERS.map(who => listen(tokens[who], stream))), own = await listen(tokens.owner, stream), board = await listen(tokens.leader, `${api}/work-board/stream`);
  await until("the streams", async () => [...heard, own].map(s => s.text()), all => all.every(text => text.includes("event: ready")));

  const id = randomUUID(), word = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: `改三个文件 ${SECRET}`, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const idle = () => until("idle", () => ok(`/own-sessions/${id}`), view => view.state === "open" && view.activity === "idle");
  const opened = await idle(), sessionId = opened.sessionId as string, seatId = opened.seatId as string;
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: word, content: `读几个文件 ${SECRET}` });
  await until("said", () => ok(`/session-work/owned%3A${sessionId}/timeline?limit=50`), value => value.entries.filter((e: any) => e.kind === "message").length >= 3);
  await idle();
  const attachment = await ok(`/sessions/${sessionId}/attachments`, { name: "note.txt", mediaType: "text/plain", dataBase64: Buffer.from(SECRET).toString("base64") }).catch(() => null);
  const [message] = await rows<{ message_id: string }>("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2 AND message_id<>$3 LIMIT 1", [projectId, sessionId, word]);
  const [role] = await rows<{ role_id: string }>("SELECT role_id FROM own_session_role WHERE project_id=$1", [projectId]);
  // It has asked somebody of the team too, who has no Session to answer in yet: what lies at that seat is theirs to read, and says nothing of where it came from.
  const [lead] = await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1 AND role_id<>$2", [projectId, role!.role_id]);
  const colleague = randomUUID(), askedId = randomUUID();
  await ok("/seats", { operationId: randomUUID(), seatId: colleague, roleId: lead!.role_id, name: "同事", reason: "试验" });
  const put = await ok(`/own-sessions/${id}/questions`, { operationId: randomUUID(), id: askedId, seatId: colleague, text: "改到哪了？" });
  assert.deepEqual([put.state, put.team.withdraw?.at], ["held", "seat"]);
  assert.deepEqual((await ok(`/own-sessions/${id}/questions`)).questions.map((value: any) => value.id), [askedId]);
  const real: Real = { session: sessionId, seat: seatId, message: message!.message_id, word, own: id, attachment: attachment?.id ?? randomUUID(),
    role: role!.role_id, asked: askedId };
  /** What gives it away: any of these in an answer. The Role is every own Session's and names none of them. */
  const secrets = [SECRET, real.session, real.seat, real.message, real.word, real.own, real.asked];

  // The streams: the owner is sent the whole of it, everybody else nothing but the beat.
  await until("the owner's frames", async () => own.text(), text => text.includes(sessionId) && text.includes("event: chat."));
  await wait(1500);
  heard.forEach((s, index) => {
    // The seat of the colleague who was asked is the team's: its own row is told, and nothing else is.
    const frames = s.text().split("\n\n").slice(0, -1).filter(frame => !new RegExp(`"objectType":"seat","objectId":"${colleague}","revision":null,"sessionId":null}$`).test(frame))
      .map(frame => /^event: (.*)$/m.exec(frame)?.[1]).filter(Boolean);
    assert.deepEqual([...new Set(frames.filter(kind => kind !== "beat" && kind !== "ready"))], [], `${OTHERS[index]} was sent:\n${s.text().slice(-1500)}`);
    for (const secret of secrets) assert.ok(!s.text().includes(secret), `${OTHERS[index]} was sent ${secret}`);
  });
  for (const secret of secrets) assert.ok(!board.text().includes(secret), `the scheduling stream carries ${secret}: ${board.text().slice(-800)}`);
  // The beat goes on as ever.
  await until("a beat", async () => heard.map(s => s.text()), all => all.every(text => text.includes("event: beat")));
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
  await idle();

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
  assert.deepEqual((await ok(`/own-sessions/${id}/questions`)).questions.map((value: any) => [value.id, value.state]), [[askedId, "held"]]);
  assert.equal((await rows("SELECT 1 FROM session_media WHERE project_id=$1 AND session_id=$2 AND actor_id<>'项目所有者' AND actor_id IS NOT NULL", [projectId, sessionId]).catch(() => [])).length, 0, serviceLog().slice(-500));
});

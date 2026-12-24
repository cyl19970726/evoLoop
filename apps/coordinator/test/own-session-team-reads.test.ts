// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The team's reads do not count the owner's own Sessions. Every list the running service registers is read before the first one
// exists and again in each state one can be in: words queued under a model pause, a Turn running, a Turn failed. Needs
// `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { as, ok, origin, projectId, restart, rows, routes, tokens, until, wait } from "./own-session-harness.js";

/** Numbers that move with the clock or with the project's one sequence of events; none says anything of whose they were. */
const steady = (value: unknown): unknown => Array.isArray(value) ? value.map(steady)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/^(head|eventSeq|cursor|observationCursor|nextCursor|availableBytes|requestId|nativeChildDiagnostics|autoRecover|since|until|from|to|sinceUtc|observed\w*|\w*At|\w*AtUtc|\w*Seconds|\w*Ms|asOf|now)$/.test(key))
    .map(([key, of]) => [key, steady(of)])) : value;

test("every list the team reads answers as it did before there was an own Session", async () => {
  const api = `/api/projects/${projectId}`, hold = randomUUID();
  // The pause is there before and after, so that only the own Sessions differ.
  await rows(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at)
    VALUES($1,$2,'codex','held','authentication_failed','试验：没放行的模型暂停',1,now())`, [projectId, hold]);
  const teamRoles = (await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1", [projectId])).map(r => r.role_id);
  const lists = routes().filter(route => route.method === "GET" && route.url.startsWith("/api/") && !route.url.includes("*") && !route.url.endsWith("/stream"))
    .flatMap(({ url }) => {
      const params = [...url.matchAll(/:(\w+)/g)].map(m => m[1]).filter(name => name !== "projectId"), path = url.replace(":projectId", projectId);
      // What hangs under one thing is that thing's own; what hangs under a Role of the team is the team's.
      return !params.length ? [path] : params.length === 1 && /\/roles\/:\w+/.test(url) ? teamRoles.map(role => path.replace(/:\w+/, role)) : [];
    });
  assert.ok(lists.length > 60, `only ${lists.length} lists were found`);
  const read = async (who: "owner" | "leader") => {
    const answers = new Map<string, string>();
    for (const path of lists) {
      // The owner's own two lists of them.
      if (who === "owner" && (path.includes("/own-sessions") || path.endsWith("/runtime/usage"))) continue;
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 1500);
      try {
        const reply = await fetch(origin + path, { signal: stop.signal, headers: { authorization: `Bearer ${tokens[who]}` } }), text = await reply.text();
        answers.set(path, `${reply.status} ${reply.headers.get("content-type")?.includes("json") ? JSON.stringify(steady(JSON.parse(text))) : text}`);
      } catch (error) { if (!stop.signal.aborted) throw error; }
      finally { clearTimeout(timer); }
    }
    return answers;
  };
  const before = { owner: await read("owner"), leader: await read("leader") };
  assert.ok([...before.leader].some(([path, answer]) => path.endsWith("/roles") && answer.includes("统筹")), "the team has a Role to be listed");
  const own: string[] = [], seats: string[] = [];
  const unchanged = async (state: string, expected = before) => {
    for (const who of ["owner", "leader"] as const) {
      const now = await read(who), differ: string[] = [];
      for (const [path, answer] of expected[who]) {
        const found = now.get(path);
        if (found === answer) continue;
        let at = 0;
        while (found !== undefined && found[at] === answer[at]) at += 1;
        differ.push(`${who} ${path}\n    before ${answer.slice(Math.max(0, at - 80), at + 160)}\n    now    ${found?.slice(Math.max(0, at - 80), at + 160)}`);
      }
      assert.equal(differ.length, 0, `${state}:\n${differ.join("\n")}`);
    }
  };

  for (const [mode, repository] of [["talk", {}], ["branch_new", { repositoryId: "app" }]] as const) {
    const id = randomUUID();
    await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "读几个文件", mode, model: "gpt-6-sol", ...repository });
    const view = await until("open", () => ok(`/own-sessions/${id}`), value => value.state === "open");
    own.push(id); seats.push(view.seatId);
  }
  // The pause holds their words, as it does the team's.
  const queued = async () => (await rows<{ n: number }>("SELECT count(*)::int AS n FROM session_message WHERE project_id=$1 AND state='queued'", [projectId]))[0]!.n;
  await until("the words queued", queued, n => n === 2);
  await unchanged("words queued under a model pause");
  // Somebody else is told there is none, in the same words as of one that never was.
  for (const path of ["", "/ending"]) {
    const theirs = await as(tokens.leader)(`/own-sessions/${own[0]}${path}`), none = await as(tokens.leader)(`/own-sessions/${randomUUID()}${path}`);
    assert.equal(theirs.status, 404, path); assert.deepEqual(theirs, none, path);
  }

  // Released: the own words go out, and the list of pauses names none of them.
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { authorization: `Bearer ${tokens.owner}`, "content-type": "application/json" },
    body: JSON.stringify({ operationId: randomUUID(), projectId, type: "runtime.providerHold.release", provider: "codex", holdId: hold, expectedVersion: 1,
      evidenceRef: "试验", reason: "试验放行" }) });
  const sent = await reply.json() as { status: string };
  assert.equal(sent.status, "applied", JSON.stringify(sent));
  const idle = (id: string) => until("idle", () => ok(`/own-sessions/${id}`), view => view.activity === "idle");
  await until("the words sent", queued, n => n === 0);
  for (const id of own) await idle(id);
  const after = { owner: await read("owner"), leader: await read("leader") };
  // The pause is now a released one, and a Turn has run; everything else is as it was before there was an own Session.
  const holds = `${api}/runtime/provider-holds`;
  for (const who of ["owner", "leader"] as const) assert.ok(!seats.some(seat => after[who].get(holds)?.includes(seat)));
  for (const who of ["owner", "leader"] as const) before[who].set(holds, after[who].get(holds)!);
  await unchanged("after the words went out");

  // A Turn running.
  await ok(`/seats/${seats[1]}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "慢慢说" });
  await until("running", () => ok(`/own-sessions/${own[1]}`), view => view.activity === "working");
  const drain = `${api}/instance-drain`, stopping = await ok("/instance-drain");
  // It holds a stop like any other, so it is counted, and it is named to nobody.
  assert.equal(stopping.inFlight.counts.messageTurns, 1);
  assert.deepEqual(stopping.inFlight.messageTurns, []);
  const drains = [drain, "/api/instance/drain"];
  await unchanged("a Turn running", { owner: without(before.owner, drains), leader: without(before.leader, drains) });
  await idle(own[1]!);

  // A Turn failed.
  await ok(`/seats/${seats[1]}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "改坏了" });
  await until("failed", async () => (await rows<{ state: string }>(`SELECT p.state FROM session_message_processing p JOIN session_message m USING(project_id,message_id)
    WHERE p.project_id=$1 AND m.content='改坏了'`, [projectId])).map(r => r.state), states => states.includes("failed"));
  await wait(1500);
  await unchanged("a Turn failed");

  // The engine's connection breaks in the middle of a Turn: the team is raised no alarm about it, and its opener still sees it.
  const third = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id: third, messageId: randomUUID(), text: "引擎挂掉", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const lost = await until("the loss on record", () => rows<{ session_id: string }>("SELECT session_id FROM session_attention WHERE project_id=$1", [projectId]), found => found.length > 0);
  const [mine] = await rows<{ session_id: string }>("SELECT session_id FROM own_session WHERE project_id=$1 AND own_session_id=$2", [projectId, third]);
  assert.ok(lost.some(row => row.session_id === mine!.session_id));
  await until("told in the Session", () => ok(`/own-sessions/${third}`), view => view.activity === "blocked");
  await wait(1500);
  const alarms = await ok("/session-attention");
  assert.deepEqual(alarms.items, []);
  await unchanged("the engine's connection lost", { owner: without(before.owner, drains), leader: without(before.leader, drains) });
  // What the service reads once at start now has them in it too.
  await restart();
  await unchanged("after a restart", { owner: without(before.owner, drains), leader: without(before.leader, drains) });
});

function without(answers: Map<string, string>, paths: string[]) { const rest = new Map(answers); for (const path of paths) rest.delete(path); return rest; }

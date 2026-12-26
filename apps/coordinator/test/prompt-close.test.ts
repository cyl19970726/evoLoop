import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, type AddressInfo, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { WorkflowService } from "@evoloop/core";
import { LiveChatFeed } from "../src/project-events/live.js";
import { ProjectEventHub } from "../src/project-events/hub.js";
import { buildServer } from "../src/server.js";
import { SchedEventHub } from "../src/work-board/hub.js";

const token = "prompt-close-test-token-0123456789ab", projectId = randomUUID(), base = `/api/projects/${projectId}`;
const credentials = [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task", "session"], identityKind: "human" }];
type Page = { items: unknown[]; cursor: number; head: number; resetRequired: boolean; more: boolean };

const dialled: Socket[] = [];

/** The service goes with its test, also with one that failed half way: a service or a connection left open keeps this process, and the whole run, from ending. */
async function start(t: TestContext, over: { getProject?: () => Promise<unknown>; events?: () => Promise<Page> } = {}) {
  const service = Object.assign(new WorkflowService({} as never), { getProject: over.getProject ?? (async () => ({ id: projectId })) });
  const events = over.events ?? (async () => ({ items: [], cursor: 0, head: 0, resetRequired: false, more: false }));
  const reads = { head: async () => 0, seats: async () => new Map<string, string>(), read: async (_: string, after: number) => ({ rows: [], cursor: after, head: 0, reset: null, more: false }) };
  const app = await buildServer({ service, credentials, readCredentials: async () => credentials,
    workBoard: { reads: { events } as never, hub: new SchedEventHub({ head: async () => 0, read: events as never }, 50) },
    projectEvents: { reads, hub: new ProjectEventHub(reads, 50), live: new LiveChatFeed(undefined), readCredentials: async () => credentials as never } } as never);
  await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(async () => { for (const socket of dialled.splice(0)) socket.destroy(); const closing = app.close(); app.server.closeAllConnections(); await closing; });
  return { app, port: (app.server.address() as AddressInfo).port };
}
/** A bare connection, so that the test and not an HTTP client decides when it is used and when it is left alone. */
async function dial(port: number, path?: string, read = true) {
  const socket = connect(port, "127.0.0.1"); dialled.push(socket); let text = "", ended = 0;
  socket.on("error", () => {}); socket.on("close", () => { ended = Date.now(); });
  if (read) socket.on("data", chunk => { text += chunk; });
  await once(socket, "connect");
  if (path) socket.write(`GET ${path} HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${token}\r\nconnection: keep-alive\r\n\r\n`);
  const until = async (what: string) => { for (const limit = Date.now() + 2000; !text.includes(what); await new Promise(r => setTimeout(r, 5))) if (Date.now() > limit) throw new Error(`waited 2 s for ${what}; got ${text.slice(-300)}`); };
  /** The service has let go when it stops; this side hears of it a moment later, after the last of the text. False: still open after two seconds. */
  const closed = async () => { for (const limit = Date.now() + 2000; !ended && Date.now() < limit;) await new Promise(r => setTimeout(r, 5)); return ended > 0; };
  return { text: () => text, closed, until, hangUp: () => socket.destroy() };
}
/** How long the service took to stop, or Infinity after five seconds (then it is torn down so that the test itself ends). */
async function stop(app: { close(): PromiseLike<unknown>; server: { closeAllConnections(): void } }): Promise<number> {
  const at = Date.now(), closing = Promise.resolve(app.close());
  const took = await Promise.race([closing.then(() => Date.now() - at), new Promise<number>(r => setTimeout(() => r(Infinity), 5000))]);
  if (took === Infinity) { app.server.closeAllConnections(); await closing; }
  return took;
}

test("two streams of each kind, a long poll, used and never used connections: the service stops within five seconds", async t => {
  const { app, port } = await start(t);
  const project = await Promise.all([1, 2].map(() => dial(port, `${base}/events/stream`)));
  const board = await Promise.all([1, 2].map(() => dial(port, `${base}/work-board/stream?after=0`)));
  const poll = await dial(port, `${base}/work-board/events?after=0&wait=30`);
  const used = await Promise.all([1, 2].map(() => dial(port, base))), unused = await Promise.all([1, 2].map(() => dial(port)));
  for (const stream of [...project, ...board]) await stream.until("event: ready");
  for (const connection of used) await connection.until(`"id":"${projectId}"`);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(poll.text(), "", "the long poll is waiting");
  const took = await stop(app);
  assert.ok(took < 5000, `stopping took ${took} ms`);
  const all = { "project stream": project, "work-board stream": board, "long poll": [poll], "used connection": used, "never used connection": unused };
  for (const [name, connections] of Object.entries(all)) for (const connection of connections) assert.ok(await connection.closed(), `every connection is hung up: ${name}`);
  for (const stream of [...project, ...board])
    assert.match(stream.text(), /event: closed\ndata: \{[^\n]*"code":"SHUTTING_DOWN","retry":true[^\n]*\}\n\n/);
  assert.match(poll.text(), /^HTTP\/1\.1 200 [\s\S]*"items":\[\]/, "the long poll is answered, not cut");
});

for (const [name, path] of [["a never used connection", undefined], ["a work-board stream", `${base}/work-board/stream?after=0`], ["a work-board long poll", `${base}/work-board/events?after=0&wait=30`]] as const)
  test(`${name} alone does not hold the service`, async t => {
    const { app, port } = await start(t), client = await dial(port, path);
    await new Promise(r => setTimeout(r, 200));
    const took = await stop(app); client.hangUp();
    assert.ok(took < 5000, `stopping took ${took} ms`);
  });

test("a request in progress is still answered in full, and its connection goes with the answer", async t => {
  let entered = () => {}; const inside = new Promise<void>(r => { entered = r; });
  const { app, port } = await start(t, { getProject: async () => { entered(); await new Promise(r => setTimeout(r, 1000)); return { id: projectId, text: "x".repeat(200_000) }; } });
  const client = await dial(port, base); await inside;
  const took = await stop(app);
  assert.ok(await client.closed(), "the connection is hung up"); client.hangUp();
  assert.ok(took >= 900, `the service waited for the answer (${took} ms)`);
  assert.ok(took < 5000, `and did not keep the connection afterwards (${took} ms)`);
  assert.match(client.text(), /^HTTP\/1\.1 200 /); assert.match(client.text(), /connection: close/i);
  // Whatever else the answer says of the project: all of it is there, down to its last byte.
  const [head, body] = client.text().split("\r\n\r\n") as [string, string]; assert.equal(Buffer.byteLength(body), Number(/^content-length: (\d+)$/im.exec(head)?.[1]));
  const { id, text } = JSON.parse(body) as { id: string; text: string }; assert.equal(id, projectId); assert.ok(text === "x".repeat(200_000), `all of the text: ${text.length}`);
});

test("a stream still being opened, and one whose client does not read, end too", async t => {
  let admit = () => {}; const admitted = new Promise<void>(r => { admit = r; });
  const opening = await start(t, { getProject: () => admitted }), late = await dial(opening.port, `${base}/work-board/stream?after=0`);
  await new Promise(r => setTimeout(r, 100));
  setTimeout(admit, 300);
  assert.ok(await stop(opening.app) < 5000); await late.until('"code":"SHUTTING_DOWN"');
  // Every read brings another 2 MB that nobody takes.
  let seq = 0;
  const full = await start(t, { events: async () => ({ items: [{ seq: ++seq, text: "x".repeat(2_000_000) }], cursor: seq, head: seq, resetRequired: false, more: seq < 10 }) });
  const deaf = await dial(full.port, `${base}/work-board/stream?after=0`, false);
  await new Promise(r => setTimeout(r, 300));
  const took = await stop(full.app); deaf.hangUp();
  assert.ok(took < 5000, `stopping took ${took} ms`);
});

/** Whether the lead has heard of what stands still: what the service told them of the Task, and what they wrote on it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { leadKnows, type Told } from "../src/shared/told";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, at = (clock: string) => `2026-01-01T${clock}:00.000Z`;
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs: 3_600_000, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
const task = uuid(1), lead = uuid(201), chief = uuid(202);
/** By itself, or in a packet with others. */
const notice = (n: number, clock: string, more: object) => ({ id: uuid(n), taskId: task, kind: "run_without_submission", occurredAt: at(clock), linkedSessionId: null, nativeTurnId: null, readAt: null, viaPacket: false, packet: null, ...more });
const inPacket = (n: number, itemState: string, readBefore = false) => ({ viaPacket: true, packet: { packetId: uuid(n), itemState, readBefore } });

test("only what got into somebody's conversation, and into whose; asked for again when it is looked at again", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient), asked: string[] = [];
  let items: object[] = [notice(11, "10:09", { linkedSessionId: lead }), notice(12, "10:08", inPacket(31, "pending")), notice(13, "10:07", {})];
  from.routes = (method, path, _body, query) => {
    if (method !== "GET") return null;
    if (path === "/work-management/notices") { asked.push(query!.get("taskId")!); return { status: 200, body: { items, nextCursor: null } }; }
    const packet = /^\/leader-notice-packets\/(.+)$/.exec(path)?.[1];
    return packet ? { status: 200, body: { packet: { id: packet, sessionId: packet === uuid(32) ? chief : lead }, attempts: [], items: [] } } : null;
  };
  const spaceId = await signedIn(app, from), ref = { name: "taskTold", id: task } as const, first = see<Told>(app, spaceId, ref);
  assert.deepEqual((await first.until(item => item.freshness === "current")).data, { told: [] }, "saved for them, or waiting for the next packet: nothing of it is there to be seen");
  assert.equal(asked[0], task); first.leave();
  items = [notice(11, "10:09", { linkedSessionId: lead, nativeTurnId: "t-1" }), notice(12, "10:08", inPacket(31, "delivered")), notice(14, "10:06", inPacket(32, "seen")), notice(15, "10:05", inPacket(31, "pending", true)), notice(16, "10:04", { linkedSessionId: lead, readAt: at("10:05") })];
  const read = see<Told>(app, spaceId, ref);
  assert.deepEqual((await read.until(item => item.data?.told.length === 5)).data!.told, [{ sessionId: lead, at: at("10:09") }, { sessionId: lead, at: at("10:08") }, { sessionId: chief, at: at("10:06") }, { sessionId: lead, at: at("10:05") }, { sessionId: lead, at: at("10:04") }]);
});

test("the lead knows of it when they were told since it stopped, or wrote something on it since", () => {
  const who = { roleId: "role-lead", sessionIds: [lead] }, since = at("10:00");
  const told = (sessionId: string, clock: string): Told => ({ told: [{ sessionId, at: at(clock) }] });
  assert.deepEqual([leadKnows(since, told(lead, "10:01"), null, who), leadKnows(since, told(lead, "09:30"), null, who), leadKnows(since, told(chief, "10:01"), null, who), leadKnows(null, told(lead, "10:01"), null, who), leadKnows(since, null, null, who), leadKnows(since, { told: [] }, null, who)],
    [true, false, false, false, false, false], "about something before it, to somebody else, not known since when, not read, and nothing");
  // The Run ended, and the Session was closed for it: which of the two is written down first is no difference.
  assert.equal(leadKnows("2026-01-01T10:00:00.400Z", told(lead, "10:00"), null, who), true);
  const wrote = (actorId: string, clock: string, more: object = {}) => ({ actionTaken: "先让它看布局那条测试。", nextCheckAt: null, publication: null, actorId, updatedAt: at(clock), ...more });
  assert.deepEqual([leadKnows(since, null, wrote("role-lead", "10:02"), who), leadKnows(since, null, wrote("role-lead", "09:58"), who), leadKnows(since, null, wrote("role-dev", "10:02"), who)], [true, false, false]);
});

/** Whether the lead has heard of what stands still: what the service told them of the Task, and what they wrote on it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownSessionNoted } from "@evoloop/contracts/own-session-store";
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
  items = [notice(11, "10:09", { linkedSessionId: lead, nativeTurnId: "t-1" }), notice(12, "10:08", inPacket(31, "delivered")), notice(14, "10:06", inPacket(32, "seen")), notice(15, "10:05", inPacket(31, "pending", true)), notice(16, "10:04", { linkedSessionId: lead, readAt: at("10:05") }), notice(17, "10:03", inPacket(32, "handled")), notice(18, "10:02", inPacket(31, "withdrawn")), notice(19, "10:01", inPacket(31, "unknown"))];
  const read = see<Told>(app, spaceId, ref);
  assert.deepEqual((await read.until(item => item.data?.told.length === 6)).data!.told, [{ sessionId: lead, at: at("10:09") }, { sessionId: lead, at: at("10:08") }, { sessionId: chief, at: at("10:06") }, { sessionId: lead, at: at("10:05") }, { sessionId: lead, at: at("10:04") }, { sessionId: chief, at: at("10:03") }]);
  // Nothing says that a notice came: it is asked for once the connection is back, and now and then while it is looked at.
  items = []; from.drop(); await read.until(item => item.data?.told.length === 0 && item.freshness === "current"); read.leave();
  const often = client(t, tempDir(t), testCipher, { tuning: { ...patient.tuning, untoldMs: 40 } }), again = see<Told>(often, await signedIn(often, from), ref); await again.until(item => item.data?.told.length === 0);
  items = [notice(11, "10:09", { linkedSessionId: lead, nativeTurnId: "t-1" })]; await again.until(item => item.data?.told.length === 1);
});

test("the lead knows of it when they were told since it stopped, or wrote something on it since", () => {
  const who = { id: "seat-lead", roleId: "role-lead", sessionIds: [lead] }, signs = new Map([["as-lead", "seat-lead"], ["as-dev", "seat-dev"]]), since = at("10:00");
  const told = (sessionId: string, clock: string): Told => ({ told: [{ sessionId, at: at(clock) }] });
  assert.deepEqual([leadKnows(since, told(lead, "10:01"), null, who, signs), leadKnows(since, told(lead, "09:30"), null, who, signs), leadKnows(since, told(chief, "10:01"), null, who, signs), leadKnows(null, told(lead, "10:01"), null, who, signs), leadKnows(since, null, null, who, signs), leadKnows(since, { told: [] }, null, who, signs)],
    [true, false, false, false, false, false], "about something before it, to somebody else, not known since when, not read, and nothing");
  // The Run ended, and the Session was closed for it: which of the two is written down first is no difference.
  assert.deepEqual(["10:00:00.400", "10:00:04.000", "10:00:50.000"].map(clock => leadKnows(`2026-01-01T${clock}Z`, told(lead, "10:00"), null, who, signs)), [true, true, false], "stopped again within the minute, the lead was told of the stop before");
  const wrote = (actorId: string, clock: string, more: object = {}) => ({ actionTaken: "先让它看布局那条测试。", nextCheckAt: null, publication: null, actorId, updatedAt: at(clock), ...more });
  const knows = (by: string, clock: string, more?: object) => leadKnows(since, null, wrote(by, clock, more), who, signs);
  // The service writes down what one signs with. Whose that is the team file says; where it is the name of the Role or the Session itself, it is known without.
  assert.deepEqual([knows("as-lead", "10:02"), knows("as-lead", "09:58"), knows("as-dev", "10:02"), knows("as-stranger", "10:02"), knows("role-lead", "10:02"), knows(lead, "10:02"), knows("role-dev", "10:02"), knows("as-lead", "10:02", { reason: ownSessionNoted })],
    [true, false, false, false, true, true, false, false], "before it, by somebody else, by nobody it is known of, and what the service wrote in their name is not theirs");
});

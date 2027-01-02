// What a button of a stopped agent's card says once the stop is let go (pages/agent/goOn.ts): once, of the button pressed last, and not at all where no release went through.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { ownSessionConflictFixLead } from "@evoloop/contracts/own-session-fix";

// What nobody watches any more is kept for a minute (data/store.ts): nothing here waits for that.
mock.timers.enable({ apis: ["setTimeout"] });

type Listener = (message: unknown) => void;
const sent: string[] = [], topics = new Map<string, Listener>();
(globalThis as { window?: unknown }).window = { evoloop: {
  request: async (name: string, input: { content?: string }) => { if (name === "chat.send") sent.push(input.content!); return { ok: true, value: {} }; },
  subscribe: (topic: { kind: string }, listener: Listener) => { topics.set(topic.kind, listener); return () => { topics.delete(topic.kind); }; },
} };
const { anotherWayWords, atButton, goOn, goOnWords, notReleased, oweGoOn, releaseUnconfirmed } = await import("../src/renderer/pages/agent/goOn");

test("only the first conflict repair is attributed to the person who pressed the button", () => {
  const text = (sender: string, round: number) => `${ownSessionConflictFixLead}\n${sender}\n推上去以后会自己再看还有没有冲突（第 ${round} 遍，最多三遍）。`;
  const first = text("这句话是使用者按了“让它解决冲突”，服务写的，他没有另外说话。", 2);
  const followUp = text("使用者先前按了‘让它解决冲突’，推上去还有冲突，这是服务接着发的，他没有另外说话。", 3);
  assert.deepEqual(atButton(first, "你"), { line: "你让它解决冲突", listed: [] });
  assert.deepEqual(atButton(followUp, "你"), { line: "第 2 遍，服务让它解决冲突", listed: [] });
});

/** One stop, pressed in its chat and on 今天: `press` asks for a release, and the rest is how one of those asked for is answered. */
function stop(sessionId: string) {
  sent.length = 0;
  const reading = (phase: string) => topics.get("resource")?.({ state: "ready", readAt: phase, data: { gate: { phase, causeId: "c1" }, hold: null } });
  return {
    press: (words: string) => oweGoOn("space", sessionId, { sessionId } as never, "c1", "t1", words),
    applied: () => goOn("space", sessionId), refused: () => notReleased("space", sessionId),
    unconfirmed: () => { releaseUnconfirmed("space", sessionId, "op"); topics.get("operations")?.([{ operationId: "op", state: "unconfirmed" }]); reading("blocked"); },
    opens: () => reading("open"), foundRefused: () => topics.get("operations")?.([{ operationId: "op", state: "refused" }]),
  };
}

test("pressed again before the first was answered, and that one turned away: the words are still owed for the first", () => {
  const applied = stop("a"); applied.press(goOnWords); applied.press(goOnWords); applied.refused();
  assert.deepEqual(sent, [], "not before it is let go"); applied.applied();
  assert.deepEqual(sent, [goOnWords]);

  const lost = stop("b"); lost.press(goOnWords); lost.press(anotherWayWords); lost.refused(); lost.unconfirmed();
  assert.deepEqual(sent, []); lost.opens(); lost.opens();
  assert.deepEqual(sent, [anotherWayWords], "of the button pressed last, once");
});

test("the first unanswered for good and the second turned away: still followed; and with both turned away nothing is owed", () => {
  const follows = stop("c"); follows.press(goOnWords); follows.press(goOnWords); follows.unconfirmed(); follows.refused(); follows.opens(); follows.opens();
  assert.deepEqual(sent, [goOnWords]);

  const later = stop("f"); later.press(goOnWords); later.press(goOnWords); later.unconfirmed(); later.foundRefused(); later.applied();
  assert.deepEqual(sent, [goOnWords], "the first is found to have been turned away while the second is on its way");

  const alone = stop("g"); alone.press(goOnWords); alone.unconfirmed(); alone.foundRefused(); alone.applied();
  assert.deepEqual(sent, [], "the only one is found to have been turned away");

  const none = stop("d"); none.press(goOnWords); none.press(goOnWords); none.refused(); none.refused(); none.applied();
  assert.deepEqual(sent, [], "somebody else let it go later");
});

test("both went through: said once", () => {
  const both = stop("e"); both.press(goOnWords); both.press(anotherWayWords); both.applied(); both.applied();
  assert.deepEqual(sent, [anotherWayWords]);
});

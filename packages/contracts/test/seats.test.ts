import { PASSING_WAITS, recoveryHold, unsettledTurn, WAIT_FOR_UNDATED_TURN, whileReadOnly } from "@evoloop/contracts/session-messages";
import assert from "node:assert/strict";
import test from "node:test";
import { inSeatSegment, seatAssignRequest, seatEntryTime, seatSendRequest } from "../src/seats.js";

const id = "00000000-0000-4000-8000-000000000001";

test("a segment keeps what started inside its window", () => {
  const segment = { from: "2026-01-02T00:00:00.000Z", to: "2026-01-03T00:00:00.000Z", againFrom: null };
  assert.equal(inSeatSegment(segment, "2026-01-01T23:59:59.000Z"), false);
  assert.equal(inSeatSegment(segment, segment.from), true);
  assert.equal(inSeatSegment(segment, segment.to), false);
  assert.equal(inSeatSegment(segment, null), true);
  assert.equal(inSeatSegment({ from: null, to: null, againFrom: null }, "2020-01-01T00:00:00.000Z"), true);
});

test("a time cut to the second is kept by the stretch its second touches, and by the later of two visits", () => {
  const change = "2026-01-02T00:00:05.700Z", before = { from: null, to: change, againFrom: null }, since = { from: change, to: null, againFrom: null };
  // Another Session on each side: each timeline holds its own Turns, so both keep their own from that second.
  assert.equal(inSeatSegment(since, "2026-01-02T00:00:05.000Z"), true);
  assert.equal(inSeatSegment(before, "2026-01-02T00:00:05.000Z"), true);
  assert.equal(inSeatSegment(since, "2026-01-02T00:00:04.000Z"), false);
  assert.equal(inSeatSegment(before, "2026-01-02T00:00:06.000Z"), false);
  // A time with a fraction is exact.
  assert.equal(inSeatSegment(since, "2026-01-02T00:00:05.600Z"), false);
  assert.equal(inSeatSegment(before, "2026-01-02T00:00:05.800Z"), false);
  // Left and taken back within one second: one timeline, so exactly one of the two keeps it.
  const first = { from: null, to: "2026-01-02T00:00:05.200Z", againFrom: change };
  const shown = [first, since].map(segment => inSeatSegment(segment, "2026-01-02T00:00:05.000Z"));
  assert.deepEqual(shown, [false, true]);
  assert.equal(inSeatSegment(first, "2026-01-02T00:00:04.000Z"), true);
});

test("an entry counts from when its words were sent, then from its Turn, then from itself", () => {
  const at = (second: number) => `2026-01-02T00:00:0${second}.500Z`;
  assert.equal(seatEntryTime({ sentAt: at(1), occurredAt: at(4) }, { sentAt: at(2), startedAt: at(3) }), at(1));
  assert.equal(seatEntryTime({ occurredAt: at(4) }, { sentAt: at(2), startedAt: at(3) }), at(2));
  assert.equal(seatEntryTime({ occurredAt: at(4) }, { startedAt: at(3) }), at(3));
  assert.equal(seatEntryTime({ occurredAt: at(4) }), at(4));
});

test("words for a seat interject unless the sender asks to queue", () => {
  assert.equal(seatSendRequest.parse({ operationId: id, messageId: id, content: " 你好 " }).whenBusy, "interject");
  assert.equal(seatSendRequest.safeParse({ operationId: id, messageId: id, content: "  " }).success, false);
});

test("a change of main Session names the tenure it replaces", () => {
  assert.equal(seatAssignRequest.safeParse({ operationId: id, sessionId: id, reason: "换" }).success, false);
});

test("a segment from a service that does not send againFrom still shows its entries", () => {
  const segment = { from: null, to: "2026-01-03T00:00:00.000Z" } as Parameters<typeof inSeatSegment>[0];
  assert.equal(inSeatSegment(segment, "2026-01-02T00:00:00.000Z"), true);
});

test("a stopped Session is described by what stopped it, and a release is asked for only when it would help", () => {
  const say = (value: Parameters<typeof recoveryHold>[0]) => { const held = recoveryHold(value); return held && [held.code, held.reason]; };
  assert.equal(recoveryHold({ phase: "open" }), null);
  assert.equal(recoveryHold({ phase: null }), null);
  assert.deepEqual(say({ phase: "blocked" }), ["RECOVERY_BLOCKED", "会话停住了，要放行。"]);
  assert.deepEqual(say({ phase: "blocked", providerHold: "authentication_failed" }), ["PROVIDER_HELD", "模型服务的登录失效了，会话停着，要请实例管理员先处理登录。"]);
  assert.match(say({ phase: "blocked", failureCategory: "authentication_failed" })![1]!, /登录.*要放行/);
  assert.doesNotMatch(say({ phase: "blocked", causeState: "unknown", selfReleasing: false })![1]!, /放行/);
  assert.doesNotMatch(say({ phase: "blocked", failureCategory: "rate_limited", selfReleasing: true })![1]!, /放行/);
  // The service was to open it by itself, and minutes later it is still closed: what stopped it is said, and that a person is needed now.
  assert.deepEqual(say({ phase: "blocked", failureCategory: "rate_limited", roomOverdue: true }), ["RECOVERY_BLOCKED", "会话上次因模型服务没有容量停住了，到点没自己恢复，要放行。"]);
  assert.equal(recoveryHold({ phase: "blocked", failureCategory: "rate_limited", roomOverdue: true })!.canRelease, true);
  assert.doesNotMatch(say({ phase: "blocked", roomOverdue: true, providerHold: "quota_exhausted" })![1]!, /放行/, "a pause comes first");
  // Clear by now, so the service opens it: said although the gate still carries the outcome it was closed with, and with no code of ours in it.
  const done = say({ phase: "blocked", causeState: "unknown", settled: "completed" })![1]!, never = say({ phase: "blocked", causeState: "failed", failureCategory: "never_started", settled: "never_began" })![1]!;
  assert.match(done, /做完了.*自动恢复/); assert.match(never, /没有跑起来.*自动恢复.*不会重发/s);
  for (const words of [done, never]) assert.doesNotMatch(words, /放行|不明|[a-z]_[a-z]/);
  assert.equal(say({ phase: "blocked", settled: "never_began", providerHold: "quota_exhausted" })![0], "PROVIDER_HELD", "a spent account comes first");
  assert.deepEqual(say({ phase: "awaiting_acceptance" }), ["RECOVERY_IN_PROGRESS", "会话在等交付验收。"]);
  for (const phase of ["retrying", "reworking", "message_pending"])
    assert.deepEqual(say({ phase }), ["RECOVERY_IN_PROGRESS", "会话已经放行，正在恢复。"]);
});

test("where the service can only be read nothing goes on by itself, and nobody is told that it will", () => {
  const later = "这个服务现在只能看，要等装上新版才会";
  for (const phase of ["retrying", "reworking", "message_pending"])
    assert.equal(recoveryHold({ phase, readOnly: true })!.reason, `已经让它接着做了，还没恢复好。${later}接着恢复。`);
  for (const [note, words] of [["原轮次已失败，没有完成时间", "上一轮出错停了"], ["原轮次已中断，没有完成时间", "上一轮中断了"], ["原生线程仍在活动", "上一轮中断了"]] as const)
    assert.equal(whileReadOnly(unsettledTurn(`等待原生终态核对：${note}`)!.reason, true), `${words}，还没核对完。${later}接着核对。`);
  // As a seat says it of words that are queued (apps/coordinator, seats/blocks.ts), and of words it kept.
  assert.equal(whileReadOnly("上一轮中断了，正在核对；话已经排队。", true), `上一轮中断了，还没核对完；话已经排队。${later}接着核对。`);
  assert.equal(whileReadOnly("上一轮中断了，正在核对。", true), `上一轮中断了，还没核对完。${later}接着核对。`);
  for (const wait of ["30 秒", "5 分钟"])
    assert.equal(whileReadOnly(`RATE_LIMITED: 模型服务暂时没有容量（第 1 次，最多再试 3 次），${wait}后自动重发，不用处理。`, true), `RATE_LIMITED: 模型服务暂时没有容量（第 1 次，最多再试 3 次）。${later}重发。`);
  const cases = [{ settled: "completed" }, { settled: "never_began" }, { settled: "other_account" }, { selfReleasing: true }, { childLossReleasing: true }] as const;
  for (const one of cases) {
    const soon = recoveryHold({ phase: "blocked", ...one })!, now = recoveryHold({ phase: "blocked", ...one, readOnly: true })!;
    assert.match(soon.reason, /会自动恢复/); assert.doesNotMatch(now.reason, /自动恢复/); assert.match(now.reason, /只能看，要等装上新版才会恢复。/);
    assert.doesNotMatch(now.reason, /会话|放行|插话/, "the desktop app would show only that it stopped");
    // Only that is said otherwise: what came of the last Turn, and that its words are not sent again.
    assert.equal(now.reason.slice(0, 9), soon.reason.slice(0, 9)); assert.equal(/再说一次/.test(now.reason), /再说一次/.test(soon.reason)); const { recovers, ...rest } = soon;
    assert.equal(recovers, true); assert.deepEqual({ ...now, reason: "" }, { ...rest, reason: "" });
  }
  assert.deepEqual(recoveryHold({ phase: "blocked", readOnly: true }), recoveryHold({ phase: "blocked" }));
  // Also where the words were saved, with a code before them and what follows after them; and only there.
  const saved = `RECOVERY_BLOCKED: ${recoveryHold({ phase: "blocked", selfReleasing: true })!.reason}恢复后，话会按先后顺序自动送过去。`;
  assert.equal(whileReadOnly(saved, false), saved); assert.equal(whileReadOnly(null, true), null); assert.equal(whileReadOnly("MESSAGE_GRANT_MISSING: x", true), "MESSAGE_GRANT_MISSING: x");
  assert.equal(whileReadOnly(saved, true), "RECOVERY_BLOCKED: 模型服务一时没有容量，先停着。这个服务现在只能看，要等装上新版才会恢复。恢复后，话会按先后顺序自动送过去。");
});

test("what gets going again by itself says so, and only that", () => {
  type Gate = Parameters<typeof recoveryHold>[0];
  const itself: Gate[] = [{ phase: "blocked", settled: "completed", causeState: "unknown" }, { phase: "blocked", settled: "never_began", causeState: "failed" }, { phase: "blocked", settled: "other_account", causeState: "failed", failureCategory: "quota_exhausted" },
    { phase: "blocked", selfReleasing: true, failureCategory: "rate_limited" }, { phase: "blocked", childLossReleasing: true, causeState: "interrupted" },
    { phase: "retrying" }, { phase: "reworking" }, { phase: "message_pending" }];
  const somebody: Gate[] = [{ phase: "awaiting_acceptance" }, { phase: "blocked", providerHold: "quota_exhausted" }, { phase: "blocked", providerHold: "authentication_failed" },
    { phase: "blocked", causeState: "unknown" }, { phase: "blocked", unreleasable: "retry_decision" }, { phase: "blocked", unreleasable: "model_settings" },
    { phase: "blocked" }, { phase: "blocked", failureCategory: "quota_exhausted" }, { phase: "blocked", failureCategory: "authentication_failed" },
    // The account comes first: what the service would open by itself stays shut while it is spent.
    { phase: "blocked", selfReleasing: true, providerHold: "quota_exhausted" }, { phase: "retrying", providerHold: "authentication_failed" }];
  for (const gate of itself) assert.equal(recoveryHold(gate)!.recovers, true, JSON.stringify(gate));
  for (const gate of somebody) assert.equal("recovers" in recoveryHold(gate)!, false, JSON.stringify(gate));
  for (const note of ["原轮次已失败，没有完成时间", "原轮次已中断，没有完成时间", "原生线程仍在活动", "无法确认原生线程空闲或未加载"])
    assert.equal("recovers" in unsettledTurn(`${WAIT_FOR_UNDATED_TURN}：${note}`)!, false, note);
  for (const gate of [...itself, ...somebody]) {
    const held = recoveryHold(gate)!;
    assert.equal(!!held.recovers && held.canRelease, false, "never both: wait, and release it");
    assert.equal("recovers" in recoveryHold({ ...gate, readOnly: true })!, false, "nothing goes on where the service can only be read");
  }
});

test("what goes on by itself for now ends with a person, or is held up by one: it does not say that it gets going", () => {
  type Gate = Parameters<typeof recoveryHold>[0];
  const without = (gate: Gate) => { const { recovers: _recovers, ...rest } = recoveryHold(gate)!; return rest; };
  for (const gate of [{ phase: "blocked", settled: "completed" }, { phase: "blocked", settled: "never_began" }, { phase: "blocked", selfReleasing: true },
    { phase: "blocked", childLossReleasing: true }, { phase: "retrying" }, { phase: "reworking" }, { phase: "message_pending" }] as Gate[]) {
    const say = (more: Partial<Gate>) => { const held = recoveryHold({ ...gate, ...more })!;
      // The words and the button stay as they are.
      assert.deepEqual(without({ ...gate, ...more }), without(gate)); return "recovers" in held; };
    assert.equal(say({ claimed: true }), false, "a claimed Task comes to its acceptance next");
    // The words that go first wait for the Session, or for nothing: they go. PASSING_WAITS, and the gate's own reason, which the pump saves on them.
    for (const wait of [null, ...PASSING_WAITS.map(code => `${code}: x`), "RATE_LIMITED: x", "RECOVERY_BLOCKED: x"]) assert.equal(say({ pinnedWait: wait }), true, String(wait));
    for (const wait of ["MEDIA_NOT_STORED: x", "IMAGE_INPUT_UNSUPPORTED: x", "MESSAGE_GRANT_MISSING: x", "MESSAGE_BUDGET_EXHAUSTED: x", "EXECUTION_PROFILE_NOT_ALLOWED: x",
      "SESSION_SET_ASIDE: x", "Session execution profile changed before the retried dispatch; nothing was sent"]) assert.equal(say({ pinnedWait: wait }), false, wait);
  }
});

test("a paused model service says what for, and nothing else does", () => {
  const why = (value: Parameters<typeof recoveryHold>[0]) => recoveryHold(value)!;
  for (const phase of ["blocked", "message_pending"]) for (const readOnly of [false, true]) {
    assert.equal(why({ phase, providerHold: "quota_exhausted", readOnly }).pausedFor, "quota");
    assert.equal(why({ phase, providerHold: "authentication_failed", readOnly }).pausedFor, "login");
    // A category of later is not taken for a spent quota, whatever the words say.
    const later = why({ phase, providerHold: "a_new_category", readOnly });
    assert.equal(later.code, "PROVIDER_HELD"); assert.equal("pausedFor" in later, false);
  }
  // It stopped for that, and the pause is over: what helps now is a release.
  for (const gate of [{ phase: "blocked", failureCategory: "quota_exhausted" }, { phase: "blocked", failureCategory: "authentication_failed" }, { phase: "blocked", selfReleasing: true },
    { phase: "blocked" }, { phase: "message_pending" }, { phase: "awaiting_acceptance" }]) assert.equal("pausedFor" in why(gate), false, JSON.stringify(gate));
  assert.equal("pausedFor" in unsettledTurn(`${WAIT_FOR_UNDATED_TURN}：原轮次已失败，没有完成时间`)!, false);
});

test("a release is offered only when it would do something", () => {
  const can = (value: Parameters<typeof recoveryHold>[0]) => recoveryHold(value)!.canRelease;
  assert.equal(can({ phase: "blocked" }), true);
  assert.equal(can({ phase: "blocked", failureCategory: "quota_exhausted" }), true);
  assert.equal(can({ phase: "blocked", providerHold: "quota_exhausted" }), false);
  assert.equal(can({ phase: "blocked", providerHold: "authentication_failed" }), false);
  assert.equal(can({ phase: "blocked", selfReleasing: true }), false);
  for (const settled of ["completed", "never_began", "other_account"] as const) assert.equal(can({ phase: "blocked", settled }), false);
  assert.equal(can({ phase: "blocked", causeState: "unknown" }), false);
  assert.equal(can({ phase: "blocked", unreleasable: "retry_decision" }), false);
  assert.equal(can({ phase: "blocked", unreleasable: "model_settings" }), false);
  for (const phase of ["retrying", "reworking", "message_pending", "awaiting_acceptance"]) assert.equal(can({ phase }), false);
});

test("only a note about a Turn that ended without a completion time is told to people", () => {
  const note = (rest: string) => unsettledTurn(`${WAIT_FOR_UNDATED_TURN}：${rest}`);
  assert.match(note("原轮次已中断，没有完成时间；等待线程连续 10 分钟没有新事件")!.reason, /中断了.*约 10 分钟/);
  assert.match(note("原轮次已失败，没有完成时间；等待线程连续 10 分钟没有新事件")!.reason, /出错停了/);
  // The thread is not quiet yet, so no time is promised.
  for (const rest of ["原生线程仍在活动", "无法确认原生线程空闲或未加载"]) assert.doesNotMatch(note(rest)!.reason, /分钟/);
  assert.equal(note("原轮次尚未确认结束"), null);
  assert.equal(unsettledTurn("SESSION_BUSY: a turn is running"), null);
  assert.equal(unsettledTurn(null), null);
});

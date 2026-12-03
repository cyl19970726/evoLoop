// shared/duties.ts: one colour per duty in the order the duties were created, where a trial stands, and the trial as a span of time.
import assert from "node:assert/strict";
import test from "node:test";
import type { RoleRecord } from "@evoloop/contracts/roles";
import { calendarDaysBetween, dutyTones, reviewDueCount, trialSpan, trialStanding, trialStandingText } from "../src/shared/duties.ts";

// Dates are built in the reader's own time zone (noon of that calendar day), so the tests say the same on any machine.
const at = (day: string) => Date.parse(`${day}T12:00:00`);
const iso = (day: string) => new Date(at(day)).toISOString();
const role = (id: string, fields: Partial<RoleRecord> & { roleClass?: "system" | "business"; templateKey?: string } = {}): RoleRecord => {
  const { roleClass = "business", templateKey, ...rest } = fields;
  return {
    projectId: "p", id, version: 1, currentRevisionId: `${id}-r`, state: "trial",
    proposal: { title: id, roleClass, ...(templateKey ? { templateKey } : {}) } as RoleRecord["proposal"],
    proposedBy: "lead", createdAtUtc: "2026-11-01T00:00:00.000Z", trialStartedAtUtc: iso("2026-11-09"), reviewAtUtc: iso("2026-11-23"), mergeTargetRoleId: null,
    ...rest,
  };
};

test("business duties take the role colours in the order they were created; Leader stands on ink; a closed duty takes no place", () => {
  const roles = [
    role("c", { createdAtUtc: "2026-11-03T00:00:00.000Z" }),
    role("lead", { roleClass: "system", templateKey: "lead", createdAtUtc: "2026-11-01T00:00:00.000Z" }),
    role("a", { createdAtUtc: "2026-11-01T00:00:00.000Z", state: "active" }),
    role("old", { createdAtUtc: "2026-11-02T00:00:00.000Z", state: "retired" }),
    role("b", { createdAtUtc: "2026-11-02T12:00:00.000Z" }),
  ];
  const tones = dutyTones(roles);
  assert.equal(tones.get("lead"), "ink");
  assert.deepEqual(["a", "b", "c"].map(id => tones.get(id)), ["blue", "sky", "violet"], "the order of creation, whatever order the read returns them in");
  assert.ok(tones.get("old"), "a closed duty still has a colour for its old agents");
  // A new duty takes the next colour and moves nobody else's.
  const grown = dutyTones([...roles, role("d", { createdAtUtc: "2026-11-20T00:00:00.000Z" })]);
  assert.deepEqual(["a", "b", "c", "d"].map(id => grown.get(id)), ["blue", "sky", "violet", "rose"]);
  // The ninth duty shares the first one's colour: there are eight.
  const many = dutyTones(Array.from({ length: 9 }, (_, index) => role(`r${index}`, { createdAtUtc: `2026-11-0${index + 1}T00:00:00.000Z` })));
  assert.equal(many.get("r8"), many.get("r0"));
  assert.equal(new Set(Array.from({ length: 8 }, (_, index) => many.get(`r${index}`))).size, 8, "eight duties, eight colours");
});

test("a trial is 待回看 once its review date is behind; an unreadable date is never 待回看", () => {
  const now = at("2026-11-28");
  assert.equal(trialStanding(role("x"), now), "due");
  assert.equal(trialStanding(role("x", { reviewAtUtc: iso("2026-12-09") }), now), "trial");
  assert.equal(trialStanding(role("x", { reviewAtUtc: "not a date" }), now), "trial");
  // On the review date itself, even after the review's own hour, the trial is not yet 待回看: the span says 就是今天, and the two must agree.
  const sameDay = role("x", { reviewAtUtc: new Date(at("2026-11-28") - 3 * 3_600_000).toISOString() });
  assert.equal(trialStanding(sameDay, now), "trial");
  assert.match(trialSpan(sameDay, now)!.label, /就是今天$/);
  assert.equal(reviewDueCount([sameDay], now), 0);
  assert.equal(trialStanding(sameDay, now + 86_400_000), "due", "the day after, it is");
  assert.equal(trialSpan(sameDay, now + 86_400_000)!.overdueDays, 1);
  assert.equal(trialStanding(role("x", { state: "active" }), now), "active");
  assert.equal(trialStanding(role("x", { state: "retirement-pending" }), now), "closing");
  assert.equal(trialStanding(role("x", { state: "candidate" }), now), "other");
  assert.equal(trialStandingText.due, "待回看");
  const roles = [role("a"), role("b", { reviewAtUtc: iso("2026-12-09") }), role("c", { state: "active" }), role("d", { reviewAtUtc: iso("2026-11-25") })];
  assert.equal(reviewDueCount(roles, now), 2, "only trials whose review date has passed");
  assert.equal(reviewDueCount([], now), 0);
});

test("a trial as a span: where the review date falls, how far past it, and the whole figure in words", () => {
  const overdue = trialSpan(role("x"), at("2026-11-28"))!;
  assert.equal(overdue.overdueDays, 5);
  assert.equal(overdue.daysLeft, 0);
  assert.equal(overdue.startLabel, "11-09");
  assert.equal(overdue.reviewLabel, "11-23");
  assert.ok(overdue.beforeReview > 60 && overdue.beforeReview < 85, `the part before the review date (${overdue.beforeReview}) is most of a 19-day span`);
  assert.equal(overdue.label, "试行从 11-09 开始，回看日 11-23，已过 5 天");
  const ahead = trialSpan(role("x"), at("2026-11-20"))!;
  assert.deepEqual([ahead.overdueDays, ahead.daysLeft, ahead.beforeReview], [0, 3, 100]);
  assert.match(ahead.label, /还有 3 天$/);
  assert.match(trialSpan(role("x"), at("2026-11-23"))!.label, /就是今天$/);
  // No start on record: the bar still says how far past the date, without a start label.
  const noStart = trialSpan(role("x", { trialStartedAtUtc: null }), at("2026-11-28"))!;
  assert.equal(noStart.startLabel, null);
  assert.equal(noStart.label, "试行回看日 11-23，已过 5 天");
  // Not on trial, or a date that cannot be read: no span, so no bar is drawn.
  assert.equal(trialSpan(role("x", { state: "active" }), at("2026-11-28")), null);
  assert.equal(trialSpan(role("x", { reviewAtUtc: "" }), at("2026-11-28")), null);
  assert.equal(calendarDaysBetween(at("2026-11-23"), at("2026-11-23") + 3_600_000), 0);
});

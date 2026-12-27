import assert from "node:assert/strict";
import test from "node:test";
import { dotLook, dotText, saidOf, squareLook } from "../src/renderer/pages/schedule/look";

const green = /--role-green/;

test("on the day's line what is done is green; the small ones of what comes round often stay grey", () => {
  assert.match(dotLook("done", false), green);
  assert.doesNotMatch(dotLook("done", true), green);
});

test("only what was seen to go well, and on time, is green", () => {
  for (const look of ["late", "doing", "cancelled", "queued", "past", "ahead", "skipped", "missed", "failed", "seen", "unsure", "waiting"] as const) assert.doesNotMatch(dotLook(look, false), green, look);
  for (const ran of ["late", "open", "cancelled", "skipped", "queued", "unknown", "failed", "missed", "seen"] as const) assert.doesNotMatch(squareLook(ran), green, ran);
  assert.match(squareLook("done"), green);
});

test("the last times are small squares, not pills", () => {
  for (const ran of ["done", "late", "missed", "seen"] as const) {
    assert.match(squareLook(ran), /\brounded-\[2px\]/, ran);
    assert.doesNotMatch(squareLook(ran), /\brounded-(sm|md|lg|full)\b/, ran);
  }
});

test("nothing is written beside the dots of a row that comes round often", () => {
  assert.equal(dotText("skipped", { often: true, named: false }), null);
  assert.equal(dotText("done", { often: true, named: true }), null);
  assert.equal(dotText("skipped", { often: false, named: false }), "said");
  assert.equal(dotText("done", { often: false, named: true }), "time");
  assert.equal(dotText("done", { often: false, named: false }), null);
  assert.equal(saidOf.past, "不知道", "with an older service nothing is known of a passed time");
});


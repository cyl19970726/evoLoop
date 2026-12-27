import assert from "node:assert/strict";
import test from "node:test";
import { dotLook, squareLook } from "../src/renderer/pages/schedule/look";

const green = /--role-green/;

test("on the day's line the dot named by its time is green when done; the small ones of what comes round often stay grey", () => {
  assert.match(dotLook("done", true), green);
  assert.doesNotMatch(dotLook("done", false), green);
});

test("only what was seen to go well is green", () => {
  for (const look of ["doing", "past", "ahead", "skipped", "missed", "failed", "seen", "unsure", "waiting"] as const) assert.doesNotMatch(dotLook(look, true), green, look);
  for (const ran of ["late", "open", "cancelled", "skipped", "queued", "unknown", "failed", "missed", "seen"] as const) assert.doesNotMatch(squareLook(ran), green, ran);
  assert.match(squareLook("done"), green);
});

test("the last times are small squares, not pills", () => {
  for (const ran of ["done", "late", "missed", "seen"] as const) {
    assert.match(squareLook(ran), /\brounded-\[2px\]/, ran);
    assert.doesNotMatch(squareLook(ran), /\brounded-(sm|md|lg|full)\b/, ran);
  }
});

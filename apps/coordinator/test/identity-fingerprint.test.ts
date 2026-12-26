import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { authConfigSchema, authenticate, localDecisionPrincipal, readIdentities } from "../src/auth.ts";

const token = "o".repeat(43), projectId = randomUUID();
const fingerprint = (value: string) => createHash("sha256").update("decision-recipient-v1\0").update(value).digest("hex");
const owner = { actorId: "owner", projectIds: [projectId], permissions: ["task", "management"], identityKind: "human" };
const read = (...entries: object[]) => readIdentities(JSON.stringify(entries));

test("an identity is written with its token or with the token's fingerprint, never both and never neither", () => {
  assert.equal(read({ ...owner, token })[0]!.token, token, "a file from before is read as it was");
  assert.equal(read({ ...owner, tokenFingerprint: fingerprint(token) })[0]!.token, undefined);
  for (const wrong of [{}, { token, tokenFingerprint: fingerprint(token) }, { token, tokenFingerprint: fingerprint("another".repeat(6)) }])
    assert.throws(() => read({ ...owner, ...wrong }), /exactly one of token and tokenFingerprint/);
  for (const wrong of ["", "a".repeat(63), "A".repeat(64), "g".repeat(64)]) assert.throws(() => read({ ...owner, tokenFingerprint: wrong }));
});

test("one token is one identity, however it is written", () => {
  const other = { ...owner, actorId: "other" };
  assert.throws(() => read({ ...owner, token }, { ...other, token }), /Tokens must be unique/);
  assert.throws(() => read({ ...owner, token }, { ...other, tokenFingerprint: fingerprint(token) }), /Tokens must be unique/);
  assert.throws(() => read({ ...owner, tokenFingerprint: fingerprint(token) }, { ...other, tokenFingerprint: fingerprint(token) }), /Tokens must be unique/);
  assert.throws(() => authConfigSchema.parse([{ ...owner, token }, { ...other, tokenFingerprint: fingerprint(token) }]), /Tokens must be unique/, "also for a server that is given its identities");
  assert.equal(read({ ...owner, tokenFingerprint: fingerprint(token) }, { ...other, tokenFingerprint: fingerprint("another".repeat(6)) }).length, 2);
});

test("who holds the token gets in by its fingerprint; the fingerprint itself opens nothing", () => {
  const credentials = read({ ...owner, tokenFingerprint: fingerprint(token) }, { ...owner, actorId: "agent", identityKind: "agent", token: "a".repeat(43) });
  assert.equal(authenticate(`Bearer ${token}`, credentials)?.actorId, "owner");
  assert.equal(authenticate(`Bearer ${"a".repeat(43)}`, credentials)?.actorId, "agent");
  for (const wrong of [fingerprint(token), `${token}x`, token.slice(1), "", "undefined"]) assert.equal(authenticate(`Bearer ${wrong}`, credentials), null, wrong);
});

test("the same token is the same person for what was asked of them, before and after only its fingerprint is kept", () => {
  const before = authenticate(`Bearer ${token}`, read({ ...owner, token }))!, after = authenticate(`Bearer ${token}`, read({ ...owner, tokenFingerprint: fingerprint(token) }))!;
  assert.ok(before.decisionSubject);
  assert.equal(after.decisionSubject, before.decisionSubject);
  assert.equal(localDecisionPrincipal(read({ ...owner, tokenFingerprint: fingerprint(token) })[0]!).decisionSubject, before.decisionSubject);
  assert.equal(JSON.stringify(after).includes(fingerprint(token)), false, "it is in nothing that is sent");
});

test("what a wrong file is refused with quotes neither a token nor a fingerprint", () => {
  const print = fingerprint(token), said = (text: string) => { try { readIdentities(text); } catch (error) { return String((error as Error).message); } return assert.fail("it was read"); };
  const whole = JSON.stringify([{ ...owner, token }, { ...owner, tokenFingerprint: print }]);
  for (const text of [whole, whole.replace(`"${token}"`, `${token}`), whole.replace(`"${print}"`, `${print}`), whole.replace(print, `${print}0`), whole.slice(0, whole.indexOf(print) + 40)]) {
    const words = said(text);
    for (const secret of [token, print]) for (let at = 0; at + 8 <= secret.length; at += 1) assert.equal(words.includes(secret.slice(at, at + 8)), false, words);
  }
});

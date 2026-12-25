/** The input box as the page has it, against a pretend main process. */
import assert from "node:assert/strict";
import test from "node:test";
import { DraftBox } from "../src/renderer/data/draft";

function main(stored: string) {
  const asked: Array<{ name: string; input: Record<string, unknown> }> = [], answers: Array<() => void> = [];
  const request = (name: string, input: Record<string, unknown>) => { asked.push({ name, input }); return new Promise(done => answers.push(() => done({ ok: true, value: name === "draft.read" ? { text: stored } : null }))); };
  (globalThis as unknown as { window: unknown }).window = { evoloop: { request } };
  return { asked, answer: async () => { for (const give of answers.splice(0)) give(); await new Promise(done => setImmediate(done)); } };
}

test("the last letter is with the main process before the page does anything else: quitting right after loses nothing", () => {
  const { asked } = main(""), box = new DraftBox("space", "chat:x"); box.subscribe(() => undefined);
  box.type("写到最后一"); box.type("写到最后一个字");
  assert.deepEqual(asked.filter(item => item.name === "draft.write").map(item => item.input), ["写到最后一", "写到最后一个字"].map(text => ({ spaceId: "space", key: "chat:x", text })));
  assert.equal(box.text(), "写到最后一个字");
});

test("what was there before appears, but never over what the person has typed meanwhile", async () => {
  const service = main("上次的"), quiet = new DraftBox("space", "chat:x"), fast = new DraftBox("space", "chat:y");
  let drawn = 0; quiet.subscribe(() => { drawn += 1; }); fast.subscribe(() => undefined);
  fast.type("已经在写");
  await service.answer();
  assert.equal(quiet.text(), "上次的"); assert.equal(drawn, 1); assert.equal(fast.text(), "已经在写");
});

test("words put back into the draft from elsewhere appear in the box on screen, and only there", () => {
  main(""); const box = new DraftBox("space", "chat:x"), leave = box.subscribe(() => undefined);
  DraftBox.shown("space", "chat:x")!.show("退回来的话");
  assert.equal(box.text(), "退回来的话"); assert.equal(DraftBox.shown("other", "chat:x"), undefined);
  leave(); assert.equal(DraftBox.shown("space", "chat:x"), undefined);
});

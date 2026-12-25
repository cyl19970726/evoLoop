import assert from "node:assert/strict";
import test from "node:test";
import { StreamedBlocks } from "../src/stream.js";

const start = (id: unknown) => ({ type: "message_start", message: { id } });
const block = (index: number, type = "text") => ({ type: "content_block_start", index, content_block: { type } });
const text = (index: number, value: string) => ({ type: "content_block_delta", index, delta: { type: "text_delta", text: value } });

test("a finished block is matched to the one that was streamed, also when an empty one before it was left out", () => {
  const blocks = new StreamedBlocks();
  for (const event of [start("msg_1"), block(0), block(1), text(1, "Hello")]) blocks.accept(event, "u");
  assert.equal(blocks.finish("msg_1", "u1", "text", "Hello"), "msg_1:1");
  assert.deepEqual(blocks.drop(), [], "an empty block was never shown, so nothing ends");
});

test("blocks that were not streamed get places of their own", () => {
  const blocks = new StreamedBlocks();
  assert.equal(blocks.finish("msg_1", "u1", "thinking", "a"), "msg_1:0");
  assert.equal(blocks.finish("msg_1", "u2", "text", "b"), "msg_1:1", "the same message, sent block by block");
  blocks.accept(start("msg_2"), "u"); blocks.accept(block(0), "u"); blocks.accept(text(0, "Half"), "u");
  assert.equal(blocks.finish("msg_3", "u3", "text", "Whole"), "msg_3:0", "the CLI fell back to a plain request");
});

test("a gateway that repeats a message ID, or sends an unusable one, cannot make two steps one", () => {
  const blocks = new StreamedBlocks(), ids: string[] = [];
  for (const [id, uuid] of [["same", "u1"], ["same", "u2"], [undefined, "u3"], ["../x y", "u4"]] as const) {
    blocks.accept(start(id), uuid); blocks.accept(block(0), "u"); blocks.accept(text(0, "x"), "u");
    ids.push(blocks.finish(id, "later", "text", "x"));
  }
  assert.deepEqual(ids, ["same:0", "same~2:0", "u3:0", "u4:0"]);
});

test("malformed and out-of-place events change nothing", () => {
  const blocks = new StreamedBlocks();
  assert.deepEqual([null, {}, text(0, "x"), start("m"), text(0, "x"), block(-1), block(0, "tool_use"), text(0, "x"), { type: "content_block_delta", index: 0 }]
    .flatMap(event => blocks.accept(event, "u")), []);
});

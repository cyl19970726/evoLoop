import assert from "node:assert/strict";
import { test } from "node:test";
import { lateRecordAcceptanceNote } from "@evoloop/contracts/acceptance-relay";
import { acceptanceDispatchContent } from "../src/acceptance-relay/automatic.ts";

const job = { taskId: "task-1", deliveryId: "delivery-1", recipient: "consumer" };

test("the acceptor of a Delivery recorded after its Run is told so; others and Flow check texts are unchanged", () => {
  const plain = acceptanceDispatchContent(job);
  assert.doesNotMatch(plain, /补记/);
  assert.equal(acceptanceDispatchContent({ ...job, recordedAfterRun: false }), plain);
  const late = acceptanceDispatchContent({ ...job, recordedAfterRun: true });
  assert.equal(late, `${plain}\n${lateRecordAcceptanceNote}`);
  assert.match(late, /Run 结束后由接收者补记的，产物不是 Run 里签名声明的，请按 Run 之外的产物核对/);
  // A Flow check item's text is the database's own and is compared with it at receipt.
  assert.equal(acceptanceDispatchContent({ ...job, content: "flow text", recordedAfterRun: true }), "flow text");
});

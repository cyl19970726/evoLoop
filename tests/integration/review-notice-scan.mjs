// A fresh gate process per scan. GitHub and the queue report are isolated;
// the notice uses the actual CLI, authenticated coordinator and operation journal.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { checkPr, makeAdapters, mergePr } from "../../scripts/release/merge-gate.mjs";
import { sweep } from "../../scripts/release/merge-worker.mjs";

const [mode, project, taskId, leader, headRefOid] = process.argv.slice(2);
const { notifyReview } = makeAdapters({
  project, repo: "example/project", apiUrl: process.env.EVOLOOP_API_URL,
  reviewNoticeCli: [process.execPath, resolve("apps/cli/dist/main.js")],
});
const number = 714;
const adapter = {
  openNumbers: () => [number], taskIds: () => [taskId],
  prView: () => ({ number, headRefOid, state: "OPEN", baseRefName: "main", headRefName: "topic",
    title: "Review fixture", body: "Task " + taskId, statusCheckRollup: [] }),
  prFiles: () => ["docs/example.md"], task: () => ({ task: {id: taskId, title: "Review notices"}, deliveries: [], observations: [] }),
  reviewFacts: () => ({ reviews: [], nominatedTasks: [taskId], leaderActorId: leader }), notifyReview,
};
const messages = [];
const result = mode === "manual"
  ? await mergePr({adapter, number, execute: true, log: message => messages.push(message)})
  : await sweep({adapter, baseBranch: "main", checkPr, mergePr,
      journal: {publish: (_number, _task, message) => messages.push(message)}});
assert.equal(result.merged, false);
const report = messages.join("\n");
assert.match(report, /缺架构审核通过/);
console.log(report);

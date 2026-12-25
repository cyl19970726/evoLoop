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
const number = 714, url = `https://github.com/example/project/pull/${number}`;
// By hand, any Task. The timer takes up only one that goes by itself, and asks for its review once it was handed in and tried.
const tried = {
  task: {id: taskId, title: "Review notices", state: "in_progress", currentRevisionId: "revision"},
  proposal: {consumer: "dev-check", completionBoundary: "used", parts: [{kind: "pull_request", name: "PR", fromMethod: true}], acceptanceItems: [{how: "Open it", expect: "It opens"}]},
  deliveries: [{id: "delivery", taskRevisionId: "revision", createdAt: "2026-12-01T10:00:00Z", submittedByActorId: "author", artifactRef: url, artifactRevision: headRefOid, technicalResult: "passed", technicalEvidence: "", reason: ""}],
  observations: [{id: "observation", deliveryId: "delivery", observer: "dev-check", actorId: "dev-check", observerKind: "agent", result: "used", createdAt: "2026-12-01T11:00:00Z",
    conditionReview: {taskRevisionId: "revision", format: "perCondition", results: [{number: 1, condition: "Open it", result: "passed", seen: "It opens"}]}}],
};
const adapter = {
  openNumbers: () => [number], taskIds: () => [taskId], repository: () => "example/project",
  prView: () => ({ number, url, headRefOid, state: "OPEN", baseRefName: "main", headRefName: "topic",
    title: "Review fixture", body: "Task " + taskId, statusCheckRollup: [] }),
  prFiles: () => ["docs/example.md"], task: () => mode === "manual" ? { task: {id: taskId, title: "Review notices"}, deliveries: [], observations: [] } : tried,
  reviewFacts: () => ({ reviews: [], nominatedTasks: [taskId], leaderActorId: leader }), notifyReview,
};
const messages = [];
const result = mode === "manual"
  ? await mergePr({adapter, number, execute: true, log: message => messages.push(message)})
  : await sweep({adapter, baseBranch: "main", press: true, checkPr, mergePr,
      journal: {publish: (_number, _task, message) => messages.push(message)}});
assert.equal(result.merged, false);
const report = messages.join("\n");
assert.match(report, /缺架构审核通过/);
console.log(report);

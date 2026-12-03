import assert from "node:assert/strict";
import test from "node:test";
import { buildModelLedger, parseTaskLabels, rejectionCategory, renderModelLedger } from "./model-ledger.mjs";

const period = {
  start: "2026-11-16T19:00:00.000Z",
  end: "2026-11-18T19:00:00.000Z",
  dates: ["2026-11-17", "2026-11-18"],
};
const original = "00000000-0000-4000-8000-000000000001";
const control = "00000000-0000-4000-8000-000000000002";
const header = "领域：脚本；大小：小；建议模型：suggested-example";
const revision = (session_id, model, patch = {}) => ({
  session_id, revision_id: session_id + "-initial", version: 1, model, reasoning_effort: "low",
  created_at: "2026-11-10T00:00:00Z", ...patch,
});
const run = (run_id, patch = {}) => ({
  run_id, task_id: original, session_id: "author", kind: "implementation", state: "completed",
  created_at: "2026-11-17T08:00:00Z", started_at: "2026-11-17T08:01:00Z", updated_at: "2026-11-17T08:03:00Z",
  first_line: header, execution_profile_snapshot: {model: "example-run", reasoningEffort: "high"}, ...patch,
});
const report = data => buildModelLedger({ projectId: "example-project", period, data });
const obs = (result, first_line = "") => ({result, first_line});
const delivery = (run_id, created_at, observations, task_id = original) => ({run_id, task_id, created_at, observations});
const usage = (session_id, patch = {}) => ({
  session_id, input_tokens: "60", output_tokens: "10", cached_input_tokens: "5",
  cost_usd: "0.000000", cost_reported: true, cost_scope: "all_turns", ...patch,
});

test("recognizes only the documented first-line labels and the optional comparison ID", () => {
  assert.deepEqual(parseTaskLabels(header + "\r\n说明"), {domain:"脚本", size:"小", originalTaskId:null});
  assert.deepEqual(parseTaskLabels(header + "；对照：" + original), {domain:"脚本", size:"小", originalTaskId:original});
  assert.deepEqual(parseTaskLabels("对照：" + original), {domain:"未标", size:"未标", originalTaskId:original});
  for (const invalid of ["说明\n" + header, header.replace("；", ""), "大小：小；领域：脚本；建议模型：x"]) {
    assert.deepEqual(parseTaskLabels(invalid), {domain:"未标", size:"未标", originalTaskId:null});
  }
  assert.equal(rejectionCategory("打回原因：没验证\r\n缺少测试"), "没验证");
  assert.equal(rejectionCategory("缺少测试\n打回原因：没验证"), "未分类");
  assert.equal(rejectionCategory("打回原因：没验证；缺少测试"), "未分类");
  assert.equal(rejectionCategory("打回原因：其他"), "未分类");
});

test("marks a comparison header without the separator before 对照 as unmarked", () => {
  const valid = "领域：验收；大小：小；建议模型：M；对照：00000000-0000-4000-8000-000000000456";
  const malformed = valid.replace("；对照：", "对照：");
  assert.deepEqual(parseTaskLabels(malformed), {domain:"未标", size:"未标", originalTaskId:null});
  const ledger = report({runs:[run("malformed", {first_line:malformed})]});
  assert.deepEqual(ledger.rows.map(row => [row.domain,row.size,row.runs]), [["未标","未标",1]]);
  assert.deepEqual(ledger.comparisons, []);
});

test("counts delivery observations like the duty ledger and takes medians from chronological attempts", () => {
  const data = {
    runs: [run("one", {usage:{inputTokens:12, outputTokens:4}, cost_usd:"0.250000"}),
      run("two", {updated_at:"2026-11-17T08:05:00Z"})],
    deliveries: [
      delivery("historic", "2026-11-15T00:00:00Z", [obs("failed")]),
      delivery("one", "2026-11-17T09:00:00Z", [obs("used"),obs("failed", "打回原因：没验证")]),
      delivery("two", "2026-11-17T10:00:00Z", [obs("notUsed"),obs("notUsed", "打回原因：没做对")]),
      delivery("two", "2026-11-18T10:00:00Z", []),
      delivery(null, "2026-11-18T11:00:00Z", [obs("used")]),
    ],
  };
  const ledger = report(data);
  assert.equal(ledger.unattributedDeliveries, 1);
  assert.deepEqual(ledger.rows, [{
    model:"example-run", effort:"high", kind:"implementation", domain:"脚本", size:"小",
    runs:2, tasks:1, deliveries:3, observed:2, accepted:1, rejected:2, rejectRate:1,
    rejectReasons:{"没做对":1,"做了不该做的":0,"没验证":1,"任务没写清":0,"未分类":1},
    medianDeliveriesUntilAccepted:2, medianRunSeconds:180,
    usage:{inputTokens:{total:12,reported:1},outputTokens:{total:4,reported:1},costUsd:{total:.25,reported:1}},
  }]);
  assert.match(renderModelLedger(ledger), /未分类 1/);
  assert.match(renderModelLedger(ledger, "text"), /报告输入\t报告输出/);
  assert.match(renderModelLedger(ledger), /12\*/);
});

test("uses timed activation, keeps pending revisions out and never substitutes the current model", () => {
  const at = "2026-11-17T09:00:00Z";
  const activation = {session_id:"author", created_at:at, revision_id:"second"};
  const ledger = report({
    runs: [
      run("before", {execution_profile_snapshot: {}, current_model:"current-example"}),
      run("after", {execution_profile_snapshot: {}, started_at:"2026-11-17T10:00:00Z", updated_at:"2026-11-17T10:04:00Z"}),
      run("unresolved", {session_id:"absent", execution_profile_snapshot: {}}),
    ],
    profiles: [revision("author","initial-model"), revision("author","second-model", {
      revision_id:"second", version:2, created_at:"2026-11-17T07:00:00Z", reasoning_effort:"max",
    })],
    profileEvents: [
      {...activation, kind:"session.executionProfile.activationStarted"},
      {...activation, kind:"session.executionProfile.active"},
    ],
    reviews: [
      {session_id:"author", result:"used", started_at:"2026-11-17T08:00:00Z", created_at:"2026-11-17T10:00:00Z"},
      {session_id:"author", result:"notUsed", created_at:"2026-11-17T11:00:00Z"},
    ],
  });
  assert.deepEqual(ledger.rows.map(row => [row.model,row.effort,row.medianRunSeconds]), [
    ["initial-model","low",120], ["second-model","max",240], ["未知","未知",120],
  ]);
  assert.deepEqual(ledger.reviewerModels, [
    {model:"initial-model", reviews:1,accepted:1,rejected:0}, {model:"second-model", reviews:1,accepted:0,rejected:1},
  ]);
  assert.match(renderModelLedger(ledger), /没报/);
});

test("keeps paired tasks and session-day usage separate from the main rows", () => {
  const first = run("base", {created_at:"2026-11-15T08:00:00Z"});
  const comparison = run("comparison", {task_id:control, first_line:"对照：" + original,
    execution_profile_snapshot:{model:"sample-model", reasoningEffort:"low"}});
  const ledger = report({
    runs:[comparison], comparisonRuns:[first,comparison], usageRuns:[run("activity", {session_id:"mixed"})],
    profiles:[revision("stable","single-model"), revision("mixed","other-model"), revision("partial","single-model")],
    usage:[usage("stable"),usage("mixed"),usage("partial",{cost_usd:"0.200000",cost_reported:false,cost_scope:"runs_only"})],
    deliveries:[
      delivery("base","2026-11-15T09:00:00Z",[{...obs("used"), before_window_end:true}]),
      delivery("comparison","2026-11-17T09:00:00Z",[{...obs("failed"), before_window_end:true}],control),
    ],
  });
  assert.deepEqual(ledger.rows, []);
  assert.deepEqual(ledger.comparisons,[{
    original:{taskId:original,models:["example-run"],passed:true,deliveries:1,runSeconds:120},
    control:{taskId:control,models:["sample-model"],passed:false,deliveries:1,runSeconds:120},
  }]);
  assert.deepEqual(ledger.usageByModel,[
    {model:"single-model",sessions:2,sessionDays:2,inputTokens:120,outputTokens:20,cachedInputTokens:10,costUsd:.2,completeCost:false},
    {model:"分不清",sessions:1,sessionDays:1,inputTokens:60,outputTokens:10,cachedInputTokens:5,costUsd:0,completeCost:true},
  ]);
});

test("reports an empty run cohort as an error", () => {
  assert.throws(() => report({runs:[]}), {code:"NO_RUNS",message:"这段时间没有读到运行"});
});

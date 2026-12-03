#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { periodFrom } from "./duty-ledger.mjs";
import { withReadOnlyMetrics } from "./lib/metrics-read-only.mjs";
import { MetricsError, TIMEZONE } from "./scheduling-metrics.mjs";

const UNKNOWN = "未知";
const UNMARKED = "未标";
const UNCLASSIFIED = "未分类";
const UNATTRIBUTABLE = "分不清";
const DAY_MS = 86_400_000;
const rejectionCategories = ["没做对", "做了不该做的", "没验证", "任务没写清"];

const fail = (code, message) => { throw new MetricsError(code, message); };
const noRuns = () => fail("NO_RUNS", "这段时间没有读到运行");
const timestamp = value => value == null ? null : new Date(value).getTime();
const firstLine = text => (text ?? "").split(/\r?\n/, 1)[0];
const clean = value => typeof value === "string" ? value.trim() || null : null;
const rejected = result => result === "failed" || result === "notUsed";
const acceptedDelivery = delivery => delivery.observations.some(observation => observation.result === "used");
const unique = values => [...new Set(values)];

const taskLabel = /^领域：([^；;]+)；大小：([^；;]+)；建议模型：([^；;]+)(?:；(对照：[^；;]+))?$/u;
const comparisonLabel = /^对照：([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function parseTaskLabels(text) {
  const line = firstLine(text).trim();
  const labels = taskLabel.exec(line);
  const comparison = comparisonLabel.exec(labels?.[4] ?? line);
  if (!labels || !clean(labels[1]) || !clean(labels[2]) || !clean(labels[3])
    || labels[3].includes("对照：") || (labels[4] && !comparison)) {
    return { domain: UNMARKED, size: UNMARKED, originalTaskId: comparisonLabel.exec(line)?.[1].toLowerCase() ?? null };
  }
  return { domain: labels[1].trim(), size: labels[2].trim(), originalTaskId: comparison?.[1].toLowerCase() ?? null };
}

export function rejectionCategory(text) {
  const category = /^打回原因：(.*)$/u.exec(firstLine(text).trim())?.[1].trim();
  return rejectionCategories.includes(category) ? category : UNCLASSIFIED;
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

/** A revision's saved timestamp is not proof that it became active. */
function profilesAt(revisions, events) {
  const bySession = groupBy(revisions, revision => revision.session_id);
  const eventsBySession = groupBy(events, event => event.session_id);
  return (sessionId, time) => {
    const at = timestamp(time);
    const saved = (bySession.get(sessionId) ?? []).filter(revision => timestamp(revision.created_at) <= at);
    const byId = new Map(saved.map(revision => [revision.revision_id, revision]));
    let active = saved.find(revision => revision.version === 1) ?? null;
    let attempting = null;
    let unresolved = false;
    for (const event of eventsBySession.get(sessionId) ?? []) {
      if (timestamp(event.created_at) > at) continue;
      if (event.kind === "session.executionProfile.activationStarted") {
        attempting = byId.get(event.revision_id) ?? null;
        unresolved = true;
      } else if (event.kind === "session.executionProfile.active") {
        active = attempting;
        attempting = null;
        unresolved = false;
      } else if (event.kind === "session.executionProfile.rejected") {
        attempting = null;
        unresolved = false;
      }
    }
    const model = clean(active?.model);
    const effort = clean(active?.reasoning_effort);
    // An effort-only revision may take effect at the next Turn without a native activation event.
    const effortAmbiguous = saved.some(revision => revision.version > active?.version &&
      clean(revision.model) === model && clean(revision.reasoning_effort) !== effort);
    return {
      model: unresolved && (!attempting || clean(attempting.model) !== model) ? null : model,
      effort: effortAmbiguous || (unresolved && (!attempting || clean(attempting.reasoning_effort) !== effort)) ? null : effort,
    };
  };
}

function runProfile(run, profileAt) {
  const snapshot = run.execution_profile_snapshot;
  const model = clean(snapshot?.model);
  const effort = clean(snapshot?.reasoningEffort);
  const historical = model && effort ? null : profileAt(run.session_id, run.started_at ?? run.created_at);
  const historicalEffort = model && model !== historical?.model ? null : historical?.effort;
  return {
    model: model ?? historical?.model ?? UNKNOWN,
    effort: effort ?? historicalEffort ?? UNKNOWN,
  };
}

function durationSeconds(run) {
  if (!["completed", "failed", "interrupted"].includes(run.state)) return null;
  const start = timestamp(run.started_at ?? run.created_at);
  const end = timestamp(run.updated_at);
  return start !== null && end !== null && end >= start ? (end - start) / 1000 : null;
}

function median(values) {
  const ordered = values.filter(value => value != null).sort((a, b) => a - b);
  if (!ordered.length) return null;
  const middle = Math.floor(ordered.length / 2);
  return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[middle]) / 2;
}

function reportedTotal(values) {
  const reported = values.filter(value => value != null);
  return {
    total: reported.length ? Number(reported.reduce((sum, value) => sum + Number(value), 0).toFixed(6)) : null,
    reported: reported.length,
  };
}

function runUsage(runs) {
  return {
    inputTokens: reportedTotal(runs.map(run => run.usage?.inputTokens)),
    outputTokens: reportedTotal(runs.map(run => run.usage?.outputTokens)),
    costUsd: reportedTotal(runs.map(run => run.cost_usd)),
  };
}

function controlSide(taskId, runs, deliveries, profileAt) {
  const taskRuns = runs.get(taskId) ?? [];
  const taskDeliveries = deliveries.get(taskId) ?? [];
  const durations = taskRuns.map(durationSeconds).filter(value => value !== null);
  const observations = taskDeliveries.flatMap(delivery =>
    delivery.observations.filter(observation => observation.before_window_end));
  return {
    taskId, models: unique(taskRuns.map(run => runProfile(run, profileAt).model)).sort(),
    passed: observations.some(observation => observation.result === "used") ? true
      : observations.some(observation => rejected(observation.result)) ? false : null,
    deliveries: taskDeliveries.length,
    runSeconds: durations.length ? durations.reduce((sum, seconds) => sum + seconds, 0) : null,
  };
}

function sessionUsage(data, period, profileAt) {
  const usageBySession = groupBy(data.usage, row => row.session_id);
  const runs = groupBy(data.usageRuns, run => run.session_id);
  const messages = groupBy(data.messages, message => message.session_id);
  const revisions = groupBy(data.profiles, profile => profile.session_id);
  const events = groupBy(data.profileEvents, event => event.session_id);
  const buckets = new Map();
  const supportStart = timestamp(period.start) - DAY_MS;
  const supportEnd = timestamp(period.end) + DAY_MS;
  for (const [session, daily] of usageBySession) {
    const initial = (revisions.get(session) ?? []).find(revision => revision.version === 1);
    const modelAt = time => profileAt(session, time).model ?? UNKNOWN;
    const configured = initial ? [modelAt(Math.max(supportStart, timestamp(initial.created_at)))] : [UNKNOWN];
    for (const event of events.get(session) ?? []) {
      const at = timestamp(event.created_at);
      if (at >= supportStart && at < supportEnd) configured.push(modelAt(at));
    }
    const activity = [
      ...(runs.get(session) ?? []).map(run => runProfile(run, profileAt).model),
      ...(messages.get(session) ?? []).map(message => modelAt(message.started_at)),
    ];
    // An ambiguous turn or more than one model anywhere in a possible bucket blocks attribution.
    const models = new Set([...configured, ...activity]);
    const model = models.size === 1 && !models.has(UNKNOWN) ? [...models][0] : UNATTRIBUTABLE;
    if (!buckets.has(model)) buckets.set(model, { sessions: 0, days: [] });
    buckets.get(model).sessions += 1;
    buckets.get(model).days.push(...daily);
  }
  return [...buckets].map(([model, { sessions, days }]) => ({
    model, sessions, sessionDays: days.length,
    inputTokens: reportedTotal(days.map(row => row.input_tokens)).total,
    outputTokens: reportedTotal(days.map(row => row.output_tokens)).total,
    cachedInputTokens: reportedTotal(days.map(row => row.cached_input_tokens)).total,
    costUsd: reportedTotal(days.map(row => row.cost_reported || Number(row.cost_usd) > 0 ? row.cost_usd : null)).total,
    completeCost: days.every(row => row.cost_reported && row.cost_scope === "all_turns"),
  })).sort((a, b) => a.model.localeCompare(b.model));
}

export function buildModelLedger({ projectId, period, data, generatedAt = new Date().toISOString() }) {
  const {
    runs, relatedRuns = [], comparisonRuns = [], deliveries = [], usage = [], usageRuns = [], messages = [],
    profiles = [], profileEvents = [], reviews = [],
  } = data;
  if (!runs.length) noRuns();
  const start = timestamp(period.start);
  const end = timestamp(period.end);
  const profileAt = profilesAt(profiles, profileEvents);
  const rowByKey = new Map();
  const controlPairs = new Map();
  const runById = new Map([...relatedRuns, ...runs].map(run => [run.run_id, run]));
  const taskDeliveries = groupBy(deliveries, delivery => delivery.task_id);
  const rowFor = run => {
    const { domain, size, originalTaskId } = parseTaskLabels(run.first_line);
    if (originalTaskId) {
      controlPairs.set(JSON.stringify([run.task_id, originalTaskId]), [run.task_id, originalTaskId]);
      return null;
    }
    const { model, effort } = runProfile(run, profileAt);
    const dimensions = { model, effort, kind: run.kind ?? UNMARKED, domain, size };
    const key = JSON.stringify(Object.values(dimensions));
    if (!rowByKey.has(key)) rowByKey.set(key, { dimensions, runs: [], taskIds: new Set(), deliveries: [], firstAcceptanceAttempts: [] });
    return rowByKey.get(key);
  };

  for (const run of runs) {
    const row = rowFor(run);
    if (!row) continue;
    row.runs.push(run);
    row.taskIds.add(run.task_id);
  }

  let unattributedDeliveries = 0;
  for (const history of taskDeliveries.values()) {
    // The collector returns order by created_at and delivery_id, across the whole selected Task history.
    const firstAccepted = history.findIndex(acceptedDelivery);
    for (const [index, delivery] of history.entries()) {
      const at = timestamp(delivery.created_at);
      if (at < start || at >= end) continue;
      const run = runById.get(delivery.run_id);
      if (!run) { unattributedDeliveries += 1; continue; }
      const row = rowFor(run);
      if (!row) continue;
      row.deliveries.push(delivery);
      if (index === firstAccepted) row.firstAcceptanceAttempts.push(index + 1);
    }
  }

  const rows = [...rowByKey.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => {
    const rejectReasons = Object.fromEntries([...rejectionCategories, UNCLASSIFIED].map(category => [category, 0]));
    let observed = 0, accepted = 0, rejects = 0;
    for (const delivery of row.deliveries) {
      if (delivery.observations.length) observed += 1;
      if (acceptedDelivery(delivery)) accepted += 1;
      const negative = delivery.observations.filter(observation => rejected(observation.result));
      if (negative.length) rejects += 1;
      for (const observation of negative) rejectReasons[rejectionCategory(observation.first_line)] += 1;
    }
    return {
      ...row.dimensions, runs: row.runs.length, tasks: row.taskIds.size, deliveries: row.deliveries.length,
      observed, accepted, rejected: rejects, rejectRate: observed ? rejects / observed : null, rejectReasons,
      medianDeliveriesUntilAccepted: median(row.firstAcceptanceAttempts),
      medianRunSeconds: median(row.runs.map(durationSeconds)), usage: runUsage(row.runs),
    };
  });

  const compareRuns = groupBy(comparisonRuns, run => run.task_id);
  const comparisons = [...controlPairs.values()].map(([control, original]) => ({
    original: controlSide(original, compareRuns, taskDeliveries, profileAt),
    control: controlSide(control, compareRuns, taskDeliveries, profileAt),
  }));

  const reviewGroups = groupBy(reviews, review => profileAt(review.session_id, review.started_at ?? review.created_at).model ?? UNKNOWN);
  const reviewerModels = [...reviewGroups].map(([model, records]) => ({
    model, reviews: records.length, accepted: records.filter(review => review.result === "used").length,
    rejected: records.filter(review => rejected(review.result)).length,
  })).sort((a, b) => a.model.localeCompare(b.model));

  return { kind: "model-ledger", projectId, generatedAt, timezone: TIMEZONE, readOnly: true,
    period, rows, unattributedDeliveries, usageByModel: sessionUsage({usage, usageRuns, messages, profiles, profileEvents}, period, profileAt),
    comparisons, reviewerModels };
}

const runQuery = where => `SELECT r.run_id,r.task_id,r.session_id,r.state,r.created_at,r.updated_at,
       r.execution_profile_snapshot,r.usage,r.cost_usd,tr.kind,bound.created_at AS started_at,
       split_part(body.body,E'\\n',1) AS first_line
  FROM runtime_run r
  JOIN task_revision tr ON (tr.project_id,tr.task_id,tr.revision_id)=(r.project_id,r.task_id,r.task_revision_id)
  LEFT JOIN document_revision body ON (body.project_id,body.document_id,body.revision_id)=
    (tr.project_id,tr.content_document_id,tr.content_revision_id)
  LEFT JOIN LATERAL (
    SELECT e.created_at FROM runtime_record_event e
    WHERE (e.project_id,e.run_id)=(r.project_id,r.run_id) AND e.kind='run.bound'
    ORDER BY e.sequence LIMIT 1
  ) bound ON true
  WHERE r.project_id=$1 AND ${where} ORDER BY r.created_at,r.run_id`;

export async function collectModelLedgerData(databaseUrl, projectId, period) {
  const range = [projectId, period.start, period.end];
  const supportStart = new Date(timestamp(period.start) - DAY_MS).toISOString();
  const supportEnd = new Date(timestamp(period.end) + DAY_MS).toISOString();
  return withReadOnlyMetrics(databaseUrl, async query => {
    const runs = await query(runQuery("r.created_at >= $2 AND r.created_at < $3"), range);
    if (!runs.length) noRuns();
    const windowDeliveries = await query(`SELECT d.task_id,d.run_id FROM delivery d
      WHERE d.project_id=$1 AND d.created_at >= $2 AND d.created_at < $3`, range);
    const runIds = new Set(runs.map(run => run.run_id));
    const relatedIds = unique(windowDeliveries.map(delivery => delivery.run_id).filter(id => id && !runIds.has(id)));
    const relatedRuns = relatedIds.length ? await query(runQuery("r.run_id=ANY($2::uuid[]) AND r.created_at < $3"),
      [projectId, relatedIds, period.end]) : [];
    const comparisons = [...runs, ...relatedRuns].flatMap(run => {
      const original = parseTaskLabels(run.first_line).originalTaskId;
      return original ? [run.task_id, original] : [];
    });
    const comparisonIds = unique(comparisons);
    const comparisonRuns = comparisonIds.length ? await query(runQuery("r.task_id=ANY($2::uuid[]) AND r.created_at < $3"),
      [projectId, comparisonIds, period.end]) : [];
    const deliveryTasks = unique([...windowDeliveries.map(delivery => delivery.task_id), ...comparisonIds]);
    const deliveries = deliveryTasks.length ? await query(`SELECT d.delivery_id,d.task_id,d.run_id,d.created_at,
      COALESCE(observations.items,'[]'::jsonb) AS observations
      FROM delivery d
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('result',o.result,'first_line',split_part(o.reason,E'\\n',1),
          'before_window_end',o.created_at < $3)
          ORDER BY o.sequence) AS items FROM consumer_observation o
        WHERE (o.project_id,o.delivery_id)=(d.project_id,d.delivery_id)
      ) observations ON true
      WHERE d.project_id=$1 AND d.task_id=ANY($2::uuid[]) AND d.created_at < $3
      ORDER BY d.created_at,d.delivery_id`, [projectId, deliveryTasks, period.end]) : [];
    const reviews = await query(`SELECT o.observation_id,o.result,o.created_at,a.session_id,m.started_at
      FROM task_acceptance_observation_link l
      JOIN task_acceptance_relay a ON (a.project_id,a.relay_id)=(l.project_id,l.relay_id)
      JOIN consumer_observation o ON (o.project_id,o.observation_id)=(l.project_id,l.observation_id)
      LEFT JOIN session_message_processing m ON (m.project_id,m.message_id,m.session_id)=(a.project_id,a.message_id,a.session_id)
        AND m.native_turn_id IS NOT NULL AND m.started_at <= o.created_at
      WHERE o.project_id=$1 AND a.session_id IS NOT NULL AND o.created_at >= $2 AND o.created_at < $3`, range);
    const usage = await query(`SELECT session_id,input_tokens,output_tokens,cached_input_tokens,cost_usd,cost_reported,cost_scope
      FROM session_usage_daily WHERE project_id=$1 AND day >= $2::date AND day <= $3::date`,
    [projectId, period.dates[0], period.dates.at(-1)]);
    const usageSessions = unique(usage.map(row => row.session_id));
    const activityParams = [projectId, supportStart, supportEnd, usageSessions];
    const usageRuns = usageSessions.length ? await query(runQuery(
      "r.created_at < $3 AND r.updated_at >= $2 AND r.session_id=ANY($4::uuid[])"), activityParams) : [];
    const messages = usageSessions.length ? await query(`SELECT session_id,started_at FROM session_message_processing
      WHERE project_id=$1 AND started_at < $3 AND updated_at >= $2 AND session_id=ANY($4::uuid[])
        AND native_turn_id IS NOT NULL`, activityParams) : [];
    const sessions = unique([...usageSessions, ...[...runs, ...relatedRuns, ...comparisonRuns, ...reviews].map(row => row.session_id)]);
    const profileParams = [projectId, sessions, supportEnd];
    const profiles = await query(`SELECT session_id,revision_id,version,model,reasoning_effort,created_at
      FROM session_execution_profile_revision WHERE project_id=$1 AND session_id=ANY($2::uuid[]) AND created_at < $3`,
    profileParams);
    const profileEvents = await query(`SELECT session_id,kind,created_at,
        substring(detail FROM '^Execution profile revision ([0-9a-f-]{36}) native resume attempt began$') AS revision_id
      FROM runtime_record_event WHERE project_id=$1 AND session_id=ANY($2::uuid[]) AND created_at < $3
        AND kind IN ('session.executionProfile.activationStarted','session.executionProfile.active','session.executionProfile.rejected')
      ORDER BY sequence`, profileParams);
    return { runs, relatedRuns, comparisonRuns, deliveries, reviews, usage, usageRuns, messages, profiles, profileEvents };
  }, { consistentSnapshot: true });
}

const reported = (metric, count) => metric.total === null ? "没报" : `${metric.total}${metric.reported < count ? "*" : ""}`;
const formatNumber = value => value == null ? "—" : value;
const passed = value => value === null ? "未验" : value ? "通过" : "打回";

export function renderModelLedger(ledger, format = "markdown") {
  const markdown = format === "markdown";
  const heading = title => markdown ? `## ${title}` : title;
  const renderTable = (headers, rows) => {
    const line = cells => markdown ? `| ${cells.map(cell => String(cell).replaceAll("|", "\\|")).join(" | ")} |` : cells.join("\t");
    return [line(headers), ...(markdown ? [line(headers.map(() => "---"))] : []), ...rows.map(line)].join("\n");
  };
  const { period } = ledger;
  const comparisons = ledger.comparisons.flatMap(({ original, control }) => [[original, "原任务"], [control, "对照"]]
    .map(([side, kind]) => [kind, side.taskId, side.models.join("、") || UNKNOWN, passed(side.passed), side.deliveries, formatNumber(side.runSeconds)]));
  return [
    markdown ? "# 模型账" : "模型账",
    `${period.dates[0]} 至 ${period.dates.at(-1)}（${TIMEZONE} 完整日）`,
    heading("模型与任务"),
    renderTable(["模型", "推理强度", "任务类型", "领域", "大小", "运行数", "任务数", "交付数", "被接受数", "打回数", "打回率",
      "接受前交付次数中位数", "运行秒数中位数", "打回原因", "报告输入", "报告输出", "报告费用 USD"],
    ledger.rows.map(row => [row.model, row.effort, row.kind, row.domain, row.size, row.runs, row.tasks, row.deliveries, row.accepted,
      row.rejected, row.rejectRate === null ? "—" : `${(row.rejectRate * 100).toFixed(1)}%`,
      formatNumber(row.medianDeliveriesUntilAccepted), formatNumber(row.medianRunSeconds),
      Object.entries(row.rejectReasons).filter(([, count]) => count > 0).map(([reason, count]) => `${reason} ${count}`).join("、") || "—",
      reported(row.usage.inputTokens, row.runs), reported(row.usage.outputTokens, row.runs), reported(row.usage.costUsd, row.runs)])),
    `无关联 Run 的交付 ${ledger.unattributedDeliveries} 份。* 表示部分记录。`,
    heading("按模型的会话日用量"),
    renderTable(["模型", "会话数", "会话日数", "输入", "输出", "缓存输入", "费用 USD"],
      ledger.usageByModel.map(row => [row.model, row.sessions, row.sessionDays, row.inputTokens, row.outputTokens, row.cachedInputTokens,
        row.costUsd === null ? "没报" : `${row.costUsd}${row.completeCost ? "" : "*"}`])),
    heading("对照组"),
    renderTable(["身份", "任务", "模型", "验收", "交付次数", "运行秒数合计"], comparisons),
    heading("验收会话"),
    renderTable(["模型", "验收数", "通过数", "打回数"], ledger.reviewerModels.map(row => [row.model, row.reviews, row.accepted, row.rejected])),
  ].join("\n\n") + "\n";
}

async function main() {
  const { values } = parseArgs({ allowPositionals: false, options: {
    project: { type: "string" }, "database-url": { type: "string" }, days: { type: "string" }, end: { type: "string" },
    start: { type: "string" }, format: { type: "string" }, out: { type: "string" }, "markdown-out": { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    process.stdout.write("Usage: npm run metrics:models -- --project UUID [--days N | --start YYYY-MM-DD] [--end YYYY-MM-DD]\n"
      + "Options: --format text|json|markdown, --out FILE, --markdown-out FILE, --database-url URL, --help\n"
      + "Connection: EVOLOOP_METRICS_DATABASE_URL (or --database-url). Default: seven complete days, Markdown output.\n");
    return;
  }
  const projectId = values.project ?? process.env.EVOLOOP_PROJECT;
  if (!projectId) fail("PROJECT_REQUIRED", "--project is required");
  const databaseUrl = values["database-url"] ?? process.env.EVOLOOP_METRICS_DATABASE_URL;
  if (!databaseUrl) fail("DATABASE_URL_REQUIRED", "set EVOLOOP_METRICS_DATABASE_URL or pass --database-url");
  const format = values.format ?? "markdown";
  if (!["json", "text", "markdown"].includes(format)) fail("INVALID_FORMAT", "--format must be text, json or markdown");
  const period = periodFrom({ days: values.days === undefined ? 7 : Number(values.days), start: values.start, end: values.end });
  const data = await collectModelLedgerData(databaseUrl, projectId, period);
  const ledger = buildModelLedger({ projectId, period, data });
  const json = `${JSON.stringify(ledger, null, 2)}\n`;
  if (values.out) writeFileSync(values.out, json);
  if (values["markdown-out"]) writeFileSync(values["markdown-out"], renderModelLedger(ledger));
  process.stdout.write(format === "json" ? json : renderModelLedger(ledger, format));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`${JSON.stringify({ error: { code: error?.code ?? "LEDGER_FAILED", message: error.message } })}\n`);
    process.exitCode = 2;
  });
}

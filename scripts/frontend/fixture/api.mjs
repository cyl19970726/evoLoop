// The fixture API: each read the screenshot pages make, answered from the synthetic project. Returns
// { status, value }, or undefined for a read the fixture does not know (the server answers an empty page and reports it).
import { actorId, ago, id, otherProject, page, project, projectId, root } from "./common.mjs";
import * as work from "./work.mjs";
import * as agents from "./agents.mjs";
import * as team from "./team.mjs";
import * as groups from "./groups.mjs";
import * as spaces from "./spaces.mjs";
import * as configuration from "./configuration.mjs";
import { jump, jumpRefs, jumpTitles } from "./jump.mjs";

const ok = value => ({ status: 200, value });
const missing = message => ({ status: 404, value: { message } });

/** Exact paths under the project. */
function projectRoutes(params) {
  const includeClosed = params.get("includeClosed") === "true";
  return {
    "": project,
    // The one pending basis change of the featured task (its detail lists the same impact).
    "/impacts": work.taskDetail(work.tasks.t1).impacts,
    "/acceptance-relay/mine": { items: [] },
    "/handoffs/inbox": page(process.env.FIXTURE_TEAM_HANDOFF === "1" ? [{
      ...work.taskDetail(work.personalTask).personalHandoff, title: work.personalTask.title, stale: false,
    }] : []),
    "/tasks": work.taskListPage(),
    "/work-management/index": params.get("view") === "documents" ? work.documentWorkIndex() : work.workIndex(includeClosed),
    "/jump/titles": jumpTitles(params.get("q") ?? ""),
    "/jump": jump(params.get("q") ?? ""),
    "/jump/refs": jumpRefs(params.get("q") ?? ""),
    "/documents": page(work.documentList({ kind: params.get("kind"), status: params.get("status"), search: params.get("search") ?? "" })),
    "/goals": page([work.goalRecord("g1"), work.goalRecord("g2")]),
    "/stages": ["s1", "s2", "s3", "s4"].map(work.stageRecord),
    // The stage projection (总览的阶段块、目标与阶段、新建任务的阶段选择): s1 is the current stage, s2 an old reviewed stage with no short name, s3 not yet accepted.
    "/stages/milestones": work.stageProjection(),
    // The verification ladder of the project's roadmap: M0.5 has no status in the roadmap table, so it says 未登记.
    "/ladder": work.ladder(),
    "/session-work": agents.directory(params.get("search") ?? "", params.get("membership") ?? "current"),
    "/session-work/changes": { items: [], nextCursor: "12", hasMore: false, resetRequired: false, metadata: agents.directory().metadata },
    "/resident-queues": agents.residentQueues(),
    "/session-lines": agents.sessionLines(),
    "/runtime/usage": agents.usage(),
    "/runtime/provider-holds": { items: process.env.FIXTURE_HOLD === "1" ? [{ projectId, id: id(990), provider: process.env.FIXTURE_HOLD_PROVIDER ?? "codex", state: "held", category: process.env.FIXTURE_HOLD_CATEGORY ?? "quota_exhausted", causeSessionId: null, causeMessageId: null,
      reason: "额度用完", version: 1, openedAt: ago(30), releasedAt: null, releasedBy: null, releaseReason: null, releaseSummary: null, impact: [], queuedMessages: 0 }] : [], observedAtUtc: ago(1) },
    "/runtime/leader-recipient-alert": { alert: null },
    "/runtime/sessions": agents.runtimeSessions(),
    "/runtime/models": agents.runtimeModels,
    "/runtime": team.runtime(),
    "/runtime/runs": team.runtimeRuns(),
    "/orchestration/status": team.orchestrationStatus(),
    "/orchestration/work-status": { items: (params.get("taskIds") ?? "").split(",").filter(Boolean).map(work.workStatus) },
    "/roles": page(team.roleList()),
    "/message-groups": groups.roster(),
    "/role-templates": team.roleTemplates(),
    "/domains": [],
    "/task-attention/items": page(work.attentionItems()),
    "/work-management/notices": page([]),
    "/acceptance-relay/overview": { work: null, capacity: agents.acceptanceCapacity(), observedAt: ago(1) },
    "/knowledge/capabilities": spaces.knowledge.capabilities,
    "/knowledge/pages": spaces.knowledge.pages(),
    "/knowledge/candidates": spaces.knowledge.candidates(),
    "/knowledge/sources/documents": spaces.knowledge.sources(),
    "/schedules": spaces.schedules.list(),
    "/scheduling/status": spaces.schedules.status(),
    "/task-timings": page(spaces.timedTasks()),
    "/routine-health": spaces.routineHealth(),
    "/evaluations": spaces.evaluations.list(),
    "/message-connectors/routes": spaces.connectors.routes(),
    "/discussions": team.discussionList(params.get("kind")),
    "/allocation-relations": team.allocationRelations(),
    "/collaboration": team.collaboration(),
    "/orchestration/loops": page([]),
    "/repositories": configuration.repositories(),
    "/capabilities": configuration.capabilities(),
    "/members": configuration.members(),
    // The roadmap block on 总览: synthetic phases, one linked stage that is active, the others not registered.
  };
}

export function answer(path, params) {
  if (path === "/api/session") return ok({ principal: { actorId, projectIds: [projectId, otherProject.id], permissions: ["task", "document", "session", "management"], decisions: true,
    identityKind: "human" }, capabilities: {} });
  if (path === "/api/projects") return ok([project, otherProject]);
  // The running version shown at the top of 总览 (made up: no commit of this repository).
  if (path === "/api/version") return ok({ commit: "0000000000000000000000000000000000000000", builtAt: ago(60 * 24), startedAt: ago(60 * 3) });
  if (path === `/api/projects/${otherProject.id}`) return ok(otherProject);
  if (!path.startsWith(root)) return undefined;
  const rest = path.slice(root.length);
  if (rest === "/session-work" && (params.get("membership") ?? "current") === "current" && process.env.FIXTURE_LEADER_DIRECTORY === "failed")
    return { status: 503, value: { message: "演示的智能体目录读取失败" } };
  const exact = projectRoutes(params);
  if (Object.hasOwn(exact, rest)) return ok(exact[rest]);
  // No message is kept here by id: answered as the service answers one it does not have.
  if (rest.startsWith("/session-messages/")) return missing("没有这条消息");

  let match;
  if ((match = /^\/tasks\/([^/]+)(?:\/(.+))?$/.exec(rest))) {
    const t = work.findTask(match[1]);
    if (!t) return missing("没有这项任务");
    const sub = match[2];
    if (!sub) return ok(work.taskDetail(t));
    if (sub === "assignment") return ok(work.assignmentOf(t));
    if (sub === "revisions") return ok(work.taskRevisions(t));
    if (sub === "timing") return ok(work.timingRecordOf(t));
    if (sub === "origin") return ok(work.originOf(t));
    if (sub === "acceptance-relay") return ok({ items: work.acceptanceRelays(t) });
    if (sub === "attention") return ok({ followUp: null, followUpHistory: [], items: work.attentionItems().filter(item => item.taskId === t.id), itemsNextCursor: null });
    return undefined;
  }
  if ((match = /^\/runtime\/runs\/([^/]+)(\/events)?$/.exec(rest))) {
    const run = team.runtimeRuns().find(item => item.id === match[1]);
    if (!run) return missing("没有这次运行");
    return ok(match[2] ? [] : run);
  }
  if ((match = /^\/knowledge\/pages\/([^/]+)(\/history|\/graph)?$/.exec(rest))) {
    const value = spaces.knowledge.page(match[1]);
    if (!value) return missing("没有这个知识页");
    return ok(match[2] === "/history" ? spaces.knowledge.history(match[1]) : match[2] === "/graph" ? spaces.knowledge.graph(match[1]) : value);
  }
  if ((match = /^\/schedules\/([^/]+)\/(revisions|occurrences)$/.exec(rest)))
    return ok(match[2] === "revisions" ? spaces.schedules.revisions(match[1]) : spaces.schedules.occurrences(match[1]));
  if ((match = /^\/evaluations\/([^/]+)$/.exec(rest))) {
    const value = spaces.evaluations.detail(match[1]);
    return value ? ok(value) : missing("没有这项评价");
  }
  if ((match = /^\/message-connectors\/routes\/([^/]+)\/deliveries$/.exec(rest))) return ok(spaces.connectors.deliveries(match[1]));
  if ((match = /^\/discussions\/([^/]+)(\/events)?$/.exec(rest))) {
    const value = team.discussionDetail(match[1]);
    if (!value) return missing("没有这项讨论");
    return ok(match[2] ? team.discussionEvents() : value);
  }
  if ((match = /^\/references\/tasks\/([^/]+)$/.exec(rest))) return ok([]);
  if ((match = /^\/orchestration\/tasks\/([^/]+)\/context$/.exec(rest))) return ok(page([]));
  if ((match = /^\/work-management\/tasks\/([^/]+)$/.exec(rest))) {
    const t = work.findTask(match[1]);
    return t ? ok(work.projection(t)) : missing("未登记");
  }
  if ((match = /^\/documents\/([^/]+)\/revisions$/.exec(rest))) {
    const d = work.findDocument(match[1]);
    return d ? ok(work.revisionPage(d)) : missing("没有这份文档");
  }
  if ((match = /^\/documents\/([^/]+)(?:\/revisions\/([^/]+)(\/original)?)?(\/tasks)?$/.exec(rest))) {
    const d = work.findDocument(match[1]);
    if (!d) return missing("没有这份文档");
    const [, , revisionId, original, tasks] = match;
    if (tasks) return ok(page(work.documentReferences(d)));
    if (!revisionId) return ok({ document: work.documentRecord(d), current: work.revisionRecord(d), adopted: d.status === "published" ? work.revisionRecord(d, d.publishedRev ?? d.rev) : null });
    if (revisionId !== d.rev && revisionId !== d.oldRev) return missing("没有这个版本");
    const revision = work.revisionRecord(d, revisionId);
    return ok(original ? { status: "available", revision, body: d.html ?? revision.body, assets: [] } : revision);
  }
  if ((match = /^\/session-work\/([^/]+)(\/.*)?$/.exec(rest))) {
    const name = agents.sessionNameOf(match[1]);
    if (!name) return missing("没有这个智能体");
    const sub = match[2];
    if (!sub) return ok(agents.snapshot(name));
    if (name.startsWith("row:")) return sub === "/messages" ? ok({ items: [], nextCursor: null, metadata: agents.directory().metadata }) : sub === "/timeline" ? ok(agents.rowTimeline(name)) : undefined;
    if (sub === "/timeline") return ok(agents.timeline(name));
    const itemRead = /^\/timeline\/items\/([^/]+)$/.exec(sub ?? "");
    if (itemRead) {
      if (agents.restrictedStepFixture(name)) return { status: 403, value: { message: "无工具详情权限" } };
      const found = agents.timelineItem(name, params.get("turnId"), decodeURIComponent(itemRead[1]));
      return found ? ok(found) : missing("没有这条内容");
    }
    if (sub === "/timeline/updates") return ok(process.env.FIXTURE_ACTIVE_ROUND === "1" && name === "dev" ? agents.timeline(name).live
      : { cursor: "3", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [] });
    if (sub === "/messages") return ok({ items: [], nextCursor: null, metadata: agents.directory().metadata });
    if (sub === "/profile") return ok(agents.observedSession(name).profile);
    return undefined;
  }
  if ((match = /^\/sessions\/([^/]+)\/direct-input-capability$/.exec(rest))) {
    const name = agents.sessionNameOf(`owned:${match[1]}`);
    if (!name) return missing("没有这个智能体");
    const expectedTurnId = agents.directInputTurnId(name);
    return ok({ available: true, mode: expectedTurnId ? "steer" : "start", expectedTurnId,
      reasonCode: expectedTurnId ? "READY_TO_STEER" : "READY_TO_START", observedAt: ago(1) });
  }
  if ((match = /^\/runtime\/sessions\/([^/]+)\/recovery$/.exec(rest))) {
    const name = agents.sessionNameOf(`owned:${match[1]}`);
    return name && !name.startsWith("row:") ? ok(agents.recovery(name)) : missing("没有恢复记录");
  }
  if ((match = /^\/roles\/([^/]+)(\/[a-z]+)?$/.exec(rest))) {
    const key = team.roleKeyOf(match[1]);
    if (!key) return missing("没有这个职责");
    const sub = match[2];
    if (!sub) return ok(team.roleRecord(key));
    if (sub === "/runtime") return ok(team.roleRuntime(key));
    if (sub === "/revisions") return ok(team.roleRevisions(key));
    if (sub === "/bindings") return ok(team.roleBindings(key));
    if (sub === "/reviews") return ok(team.roleReviews(key));
    if (sub === "/standing") return ok(team.roleStanding(key));
    if (["/hosts", "/handoffs", "/decisions"].includes(sub)) return ok([]);
    return undefined;
  }
  if ((match = /^\/stages\/([^/]+)\/reviews$/.exec(rest))) return ok(work.stageReviews[match[1]] ?? []);
  return undefined;
}

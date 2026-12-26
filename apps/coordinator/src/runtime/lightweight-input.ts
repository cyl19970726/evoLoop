import { createHash } from "node:crypto";
import type { BasisSet, RuntimeRunRecord, TaskRevision } from "@evoloop/contracts";
import type { TaskProposal } from "@evoloop/contracts/workflow";
import type { FixedDocumentSummary } from "./materials.js";
import { PreflightError } from "./preflight-report.js";
import { parseQueueHandoff } from "@evoloop/contracts/runtime-handoff";
import { prototypePageLines, taskMethodLines, type TaskMethodForHandoff } from "../task-methods/index.js";
import { partsToHandIn } from "@evoloop/core/task-parts";
import { partTitle, partWords } from "@evoloop/contracts/task-parts";

export const lightweightInputProtocol = "evoloop-lightweight-v1";
export interface CliBootstrap { command: string; actorId: string }
/** `revisionId` null: the Role has no accepted text yet (its first proposal is pending); the packet says so instead of pointing at the proposal. */
export interface RoleContextReference { roleId:string; revisionId:string|null;
  skills:Array<{path:string;commit:string;contentHash:string}> }
const maxInputBytes = 256 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function preview(value: string, maxBytes: number) {
  let text = "", bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes) break;
    text += character; bytes += size;
  }
  // A long encoded token is a material pointer, never useful as a partial first-message excerpt.
  const rawPrefix = text;
  text = text.replace(/data:[^\s;,]{1,100};base64,[A-Za-z0-9+/=]+/gi, "[encoded resource omitted]")
    .replace(/[A-Za-z0-9+/=]{256,}/g, "[long token omitted]");
  const totalBytes = Buffer.byteLength(value, "utf8");
  return { text, totalBytes, truncated: bytes < totalBytes || text !== rawPrefix };
}

/** This is the exact native Turn message; the Run inputHash still hashes run.input alone. */
export function buildLightweightInput(run: RuntimeRunRecord, revision: TaskRevision, basis: BasisSet,
  documents: FixedDocumentSummary[], cliBootstrap: CliBootstrap | null = null,
  roleContext: RoleContextReference | null = null, acceptancePolicy: TaskProposal | null = null,
  taskMethod: TaskMethodForHandoff | null = null, prototypePage: TaskMethodForHandoff | null = null) {
  // The method travels with the Task, not with the Role: the executor reads it through its own Role's fixed-skill route.
  const readOf = (page: TaskMethodForHandoff | null) => page?.state === "skill" && roleContext && cliBootstrap
    ? `${cliBootstrap.command} get '/api/projects/${run.projectId}/roles/${roleContext.roleId}/skills/${page.method.name}?commit=${page.method.commit}&hash=${page.method.contentHash}'` : null;
  const methodRead = readOf(taskMethod), prototypeRead = readOf(prototypePage);
  const methodText = taskMethod ? taskMethodLines(taskMethod, "executor", methodRead) : null;
  const prototypeText = prototypePage ? prototypePageLines(prototypePage, "executor", prototypeRead) : null;
  // Only a Task that says what it hands in, piece by piece, carries this; any other message stays byte for byte as it was.
  const agreed = acceptancePolicy?.taskId === run.taskId && acceptancePolicy.projectId === run.projectId ? acceptancePolicy.parts : undefined;
  const handIn = agreed ? partsToHandIn(agreed, revision.visualEvidence).map(part => `${partTitle(part)}：${partWords[part.kind].handIn}`) : [];
  const handInText = handIn.length ? `这件任务要交 ${handIn.length} 样，少一样交不上。一样当主件（有 PR 的，PR 当主件），别的写进交付的 parts，名字照抄。\n${handIn.map(line => `- ${line}`).join("\n")}` : null;
  if (revision.id !== run.taskRevisionId || revision.taskId !== run.taskId ||
      basis.id !== run.basisSetId || basis.taskRevisionId !== run.taskRevisionId ||
      hash(run.input) !== run.inputHash ||
      documents.length !== new Set(documents.map(document => `${document.documentId}:${document.revisionId}`)).size ||
      !documents.some(document => document.documentId === revision.contentDocumentId &&
        document.revisionId === revision.contentRevisionId))
    throw new PreflightError("FIXED_SOURCE_INVALID", { kind: "task", id: run.taskId, revisionId: run.taskRevisionId });
  const queue = parseQueueHandoff(run.input);
  if (queue) {
    if (queue.taskId !== run.taskId || queue.taskRevisionId !== run.taskRevisionId ||
        queue.basisSetId !== run.basisSetId || !cliBootstrap ||
        cliBootstrap.actorId !== queue.channel.recipientActorId)
      throw new PreflightError(!cliBootstrap ? "CLI_ENTRY_UNAVAILABLE" : "FIXED_SOURCE_INVALID",
        { kind: "task", id: run.taskId, revisionId: run.taskRevisionId });
    const introduction = revision.content.replace(/^# .+\n+/, "").split(/\n\s*\n/)[0]?.trim() ?? "";
    const purposePreview = preview(introduction, 900);
    const shortPurpose = purposePreview.text ? `\n${purposePreview.text}${purposePreview.truncated ? "…（完整目标见固定接手结果）" : ""}\n` : "";
    const reasonPreview = queue.reason ? preview(queue.reason, 600) : null;
    const reason = reasonPreview?.truncated ? "详情见固定接手结果" : queue.reason ?? "查看固定接手结果";
    const change = queue.kind === "queue.claim" ? "" :
      `\n## 本轮变化\n${queue.kind === "queue.retryFailed" ? "重试" : "接续"}：${reason}。`+
      (queue.previousRun ? `来源 Run ${queue.previousRun.id}，输入 SHA-256 ${queue.previousRun.inputHash}。` : "")+
      (queue.answers.length ? `本轮有 ${queue.answers.length} 份仍有效的已答问题固定修订，请在接手结果中读取。` : "")+
      (queue.legacySource ? "本轮还须按接手结果校验读取旧协议来源指令。" : "")+"\n";
    const acceptanceLine = acceptancePolicy?.taskId === run.taskId && acceptancePolicy.projectId === run.projectId && acceptancePolicy.acceptanceMode
      ? `\n验收方式：${acceptancePolicy.acceptanceMode === "human_required" ? "指定真人本人使用" : "不同 Agent 实际使用"}；指定消费者：${acceptancePolicy.consumer || "未指定"}。交付和实际使用分别留证。\n` : "";
    const roleRead=roleContext&&cliBootstrap ? `\n## 职责与适用 skill\n`+(roleContext.revisionId
        ? `职责固定修订：${cliBootstrap.command} get /api/projects/${run.projectId}/roles/${roleContext.roleId}/revisions/${roleContext.revisionId}\n`
        : "职责：还没有生效的职责文本（首个提案仍待决定），不按提案文本行事。\n")+
      roleContext.skills.map(skill=>`${cliBootstrap.command} get '/api/projects/${run.projectId}/roles/${roleContext.roleId}/skills/${skill.path.split("/")[2]}?commit=${skill.commit}&hash=${skill.contentHash}'`).join("\n")+
      "\n首次承接、职责或 skill 变化、上下文不可用时读取这些固定版本；正常接续只需核版本引用。\n" : "";
    const input = `[evoloop-run-operation:${run.operationId}]\n# 任务：${revision.title}\n${shortPurpose}`+
      `\n## 开始\n读取本次固定目标、完整验收、变化与资料目录：\n\n`+
      `\`\`\`sh\n${cliBootstrap.command} handoff ${run.id} --project ${run.projectId} --hash ${run.inputHash}\n\`\`\`\n`+
      `先用同一入口的 session 命令核身份；正文与附件按目录中的固定修订和哈希分段读取。`+
      change+acceptanceLine+roleRead+(methodText ? `\n## 这一类事的方法\n${methodText}\n` : "")+(prototypeText ? `\n## 改页面照的那一页\n${prototypeText}\n` : "")+(handInText ? `\n## 要交的几样\n${handInText}\n` : "")+`\n## 反馈与交付\n交给 ${queue.channel.issuerActorId}。当前 Task 通道 ${queue.channel.discussionId}；用已核身份在这里提问和交结果。`+
      `原生 Turn 完成不等于 Delivery、实际使用或 Task 关闭。\n`;
    const byteLength = Buffer.byteLength(input, "utf8");
    if (byteLength > maxInputBytes) throw new PreflightError("INPUT_LIMIT",
      { kind: "task", id: run.taskId, revisionId: run.taskRevisionId }, byteLength, maxInputBytes);
    return { protocol: "evoloop-markdown-v2", input, contentHash: hash(input), byteLength };
  }
  const source = (document: FixedDocumentSummary) => ({ role: document.documentId === revision.contentDocumentId &&
    document.revisionId === revision.contentRevisionId ? "primary" : "basis", ...document });
  const inlineInput = Buffer.byteLength(run.input, "utf8") <= 16 * 1024 ? run.input : null;
  const taskPreview = preview(revision.content, 1200), acceptancePreview = preview(revision.acceptance, 1200);
  const needsCli = inlineInput === null || taskPreview.truncated || acceptancePreview.truncated ||
    documents.some(document => document.documentId !== revision.contentDocumentId ||
      document.revisionId !== revision.contentRevisionId || document.bodyBytes === null || document.assetCount > 0);
  if (!cliBootstrap && needsCli)
    throw new PreflightError("CLI_ENTRY_UNAVAILABLE", { kind: "task", id: run.taskId, revisionId: run.taskRevisionId });
  const fixed = {
    protocol: lightweightInputProtocol, projectId: run.projectId, taskId: run.taskId,
    taskRevisionId: run.taskRevisionId, basisSetId: run.basisSetId,
    runId: run.id, sessionId: run.sessionId, operationId: run.operationId,
    title: revision.title,
    taskPreview, acceptancePreview,
    acceptancePolicy: acceptancePolicy?.taskId === run.taskId && acceptancePolicy.projectId === run.projectId ? {
      mode: acceptancePolicy.acceptanceMode ?? null, consumer: acceptancePolicy.consumer || null,
      useRequired: acceptancePolicy.useRequired,
    } : null,
    runInstructionPreview: { ...preview(run.input, 4096), inputHash: run.inputHash },
    runInstructionExactInline: inlineInput,
    cliBootstrap: cliBootstrap ? { ...cliBootstrap, source: "verified-run-binding" } : null,
    roleContext:roleContext&&cliBootstrap?{...roleContext,inForce:!!roleContext.revisionId,
      readRole:roleContext.revisionId ? `${cliBootstrap.command} get /api/projects/${run.projectId}/roles/${roleContext.roleId}/revisions/${roleContext.revisionId}` : null,
      readSkills:roleContext.skills.map(skill=>`${cliBootstrap.command} get '/api/projects/${run.projectId}/roles/${roleContext.roleId}/skills/${skill.path.split("/")[2]}?commit=${skill.commit}&hash=${skill.contentHash}'`)}:null,
    ...(taskMethod && methodText ? { taskMethod: { ...taskMethod, read: methodRead, guidance: methodText } } : {}),
    ...(prototypePage && prototypeText ? { prototypePage: { ...prototypePage, read: prototypeRead, guidance: prototypeText } } : {}),
    ...(handInText ? { handIn: handInText } : {}),
    runInstructionRead: {
      requiredBeforeAction: true, inputHash: run.inputHash, totalBytes: Buffer.byteLength(run.input, "utf8"),
      command: cliBootstrap ? `${cliBootstrap.command} run-input ${run.id} --project ${run.projectId} --hash ${run.inputHash} --out NEW_PRIVATE_FILE` : null,
      subcommand: `run-input ${run.id} --project ${run.projectId} --hash ${run.inputHash} --out NEW_PRIVATE_FILE`,
      path: `/api/projects/${run.projectId}/runtime/runs/${run.id}/input`,
    },
    fixedDocuments: documents.map(source),
    taskCatalogPath: `/api/projects/${run.projectId}/tasks/${run.taskId}/revisions/${run.taskRevisionId}/materials`,
  };
  const input = `[evoloop-run-operation:${run.operationId}]\n${JSON.stringify(fixed)}\n` +
    "This is a bounded handoff, not the full Task or original materials. Before acting, use runInstructionRead.command when supplied to read and verify the complete exact Run instruction with its fixed inputHash; this includes queue answers, continuation, retry and Task-channel directions even when the preview looks complete. The exact Run instruction is also included inline when short enough; verify it against inputHash. " +
    (roleContext && cliBootstrap && !roleContext.revisionId
      ? "roleContext.inForce is false: this Role has no accepted text in force yet (its first proposal is still pending), so there is no fixed Role to read and the proposal text is not your duty. Read its fixed skill versions (roleContext.readSkills) on first assignment, after a change, or when context is unavailable. "
      : "If roleContext exists, read its fixed Role and skill versions on first assignment, after a revision change, or when context is unavailable. ") +
    "Do not guess a CLI path or search for credentials. For catalog commands, replace their illustrative 'evoloop' prefix with cliBootstrap.command. Read the fixed Task material catalog, then page through required text and fetch selected assets separately. Verify returned revision IDs and SHA-256. Read complete Task acceptance when its excerpt is truncated. Preserve the fixed basis; a newer current revision is not a substitute. Native Turn completion is not Delivery or consumer use.";
  const byteLength = Buffer.byteLength(input, "utf8");
  if (byteLength > maxInputBytes) throw new PreflightError("INPUT_LIMIT", { kind: "task", id: run.taskId, revisionId: run.taskRevisionId }, byteLength, maxInputBytes);
  return { protocol: lightweightInputProtocol, input, contentHash: hash(input), byteLength };
}

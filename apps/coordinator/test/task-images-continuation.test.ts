// A reviewed continuation of an interface Task's Run: the first message says what it really carries, its Task text is the approved one,
// and any difference from the approved input is recorded. Real picture preparation (files, blobs), the real runner; a fake native runtime
// that records what each start received, and a fake trusted service that keeps the Run and its proof.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowService } from "@evoloop/core";
import type { RuntimeWorkflowService } from "@evoloop/core/runtime";
import type { ContinuationInputChange, RuntimeBinding, RuntimeCapabilities, RuntimePage, RuntimePort, RuntimeSessionSpec, RuntimeTurn } from "@evoloop/contracts/runtime";
import type { Principal, RuntimeRunRecord, RuntimeSessionRecord, TaskRevision } from "@evoloop/contracts";
import type { DocumentAsset, DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import type { BlobPayload, BlobRead, BlobStore } from "@evoloop/contracts/sources";
import { RuntimeServerError } from "@evoloop/adapter-codex-app-server";
import { RuntimeRunner } from "../src/runtime/runner.js";
import { taskImagePath } from "../src/runtime/task-images.js";

const projectId = randomUUID(), actorId = "reviewer";
const principal: Principal = { actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const BODY = "任务正文：照原型把今天页改成日报。\n";

function scenario() {
  const bytes = new Map<string, Uint8Array>();
  const asset = (path: string): DocumentAsset => {
    const data = new TextEncoder().encode(`png bytes of ${path}`); const blobId = randomUUID(); bytes.set(blobId, data);
    return { path, blobId, contentHash: sha(data), size: data.length, mediaType: "image/png" };
  };
  const visual: DocumentPayloadRevision = { projectId, documentId: randomUUID(), id: randomUUID(), previousRevisionId: null, format: "html",
    mediaType: "text/html", originalName: "index.html", body: null, payloadRef: null, contentHash: "0".repeat(64), entrypoint: "index.html",
    assetsManifest: [asset("current/today.png"), asset("target/report.png")], author: "a", reason: "r", createdAt: new Date().toISOString() };
  const revision = { visualEvidence: { affectsInterface: true, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision;
  const unreadable = new Set<string>();
  const blobs = { read: async (payload: BlobPayload): Promise<BlobRead> => {
    const data = bytes.get(payload.id);
    return !data || unreadable.has(payload.id) ? { status: "unavailable", payload, reason: "missing" } : { status: "available", payload, bytes: data };
  } } as unknown as BlobStore;

  const session = { projectId, id: randomUUID(), roleId: "development", cwd: "/tmp/evoloop-fixture", authorizationScope: "task:bounded",
    model: null, sandbox: "read-only", approvalPolicy: "on-request", state: "ready", version: 3, nativeThreadId: randomUUID(),
    nativeSessionId: "owned-session", operationId: randomUUID(), actorId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as RuntimeSessionRecord;
  let run: RuntimeRunRecord = { projectId, id: randomUUID(), taskId: randomUUID(), taskRevisionId: randomUUID(), basisSetId: randomUUID(),
    sessionId: session.id, operationId: randomUUID(), input: "bounded input", inputHash: "hash", state: "requested", version: 1,
    nativeTurnId: null, interruptRequested: false, resultSummary: null, actorId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };

  let change: ContinuationInputChange | undefined;
  const sent: Array<{ operationId: string; input: string; images: Array<{ path: string; sha: string }> }> = [];
  const native = {
    ready: true, takesImages: true, rejectResume: true, turns: [] as RuntimeTurn[],
    async open() { this.ready = true; }, async close() { this.ready = false; }, isReady() { return this.ready; },
    onDisconnect() { return () => {}; }, onApprovalRequest() { return () => {}; }, async registerBinding() {},
    capabilities(): RuntimeCapabilities { return { delivery: { imageInput: this.takesImages } } as RuntimeCapabilities; },
    async resume(binding: RuntimeBinding, _spec: RuntimeSessionSpec) {
      if (this.rejectResume) { this.rejectResume = false;
        throw new RuntimeServerError("thread/resume", 7, -32600, `thread ${session.nativeThreadId} already has an active writer`, session.nativeThreadId!); }
      return binding;
    },
    async inspect() { return { thread: { id: session.nativeThreadId, sessionId: session.nativeSessionId, cwd: session.cwd, source: "appServer" } }; },
    async listTurns(): Promise<RuntimePage<RuntimeTurn>> { return { data: this.turns, nextCursor: null }; },
    async listItems(): Promise<RuntimePage<unknown>> { return { data: [], nextCursor: null }; },
    async startTurn(_binding: RuntimeBinding, input: string, operationId: string, _profile: unknown, extra?: { images?: string[] }) {
      // What the native side received: the text, and each picture's bytes as read from the path it was given.
      const images = await Promise.all((extra?.images ?? []).map(async path => ({ path, sha: sha(await readFile(path)) })));
      sent.push({ operationId, input, images });
      const turn = { id: `turn-${sent.length}`, status: "inProgress", completedAtUtc: null } as RuntimeTurn;
      this.turns.push(turn); return turn;
    },
  };
  const trusted = {
    canStartRecoveredRun: async () => true,
    beginDispatch: async (_p: string, _id: string, receipt: { contentHash: string }) => { run = { ...run, state: "dispatching", inputHash: receipt.contentHash }; },
    markRunUnknown: async (_p: string, _id: string, _reason: string, proof?: Record<string, unknown>) => {
      run = { ...run, state: "unknown", preTurnProof: proof ? { ...proof, observedAtUtc: new Date().toISOString(), status: "observed",
        decisionOperationId: null, reviewerActorId: null, evidenceRef: null } as RuntimeRunRecord["preTurnProof"] : run.preTurnProof };
      return run;
    },
    claimPreTurnContinuation: async (_p: string, _id: string, value?: ContinuationInputChange) => {
      if (run.preTurnProof?.status !== "approved") return null;
      run = { ...run, preTurnProof: { ...run.preTurnProof, status: "attempting" } };
      change = value; return run;
    },
    bindTurn: async (_p: string, _id: string, turnId: string) => { run = { ...run, state: "running", nativeTurnId: turnId }; return run; },
  } as unknown as RuntimeWorkflowService;
  const workflow = { getRuntimeSession: async () => session, getDocumentPayloadRevision: async () => visual } as unknown as WorkflowService;
  let root = "", body = BODY;
  const make = () => {
    const runner = new RuntimeRunner({ runtimeFactory: () => native as unknown as RuntimePort, workflow, trusted, principals: [principal],
      canWrite: () => true, allowedCwd: async () => true, hasGrant: () => true, taskImageRoot: root, blobsForPrincipal: async () => blobs } as never);
    Object.assign(runner, { runtime: native, available: true });
    // Only the Task's own text is fixed here; the pictures are prepared for real.
    (runner as unknown as { taskBody: () => Promise<unknown> }).taskBody = async () =>
      ({ protocol: "evoloop-lightweight-v1", body, revision, fixedRevisions: [] });
    return (value: RuntimeRunRecord) => (runner as unknown as { process(p: Principal, r: RuntimeRunRecord): Promise<boolean> }).process(principal, value);
  };
  return {
    native, sent, visual, unreadable, session,
    get run() { return run; }, get change() { return change; },
    set body(value: string) { body = value; },
    async open() { root = await mkdtemp(join(tmpdir(), "task-images-continuation-")); return make(); },
    async close() { await rm(root, { recursive: true, force: true }); },
    /** The pictures are gone: their files on disk and the target's Blob both. */
    async lose() { for (const item of visual.assetsManifest) { unreadable.add(item.blobId); await unlink(taskImagePath(root, projectId, item)).catch(() => {}); } },
    approve() { run = { ...run, preTurnProof: { ...run.preTurnProof!, status: "approved", decisionOperationId: randomUUID(), reviewerActorId: actorId, evidenceRef: "review" } }; },
  };
}

/** The first message says what it carries: attached pictures counted exactly; none attached, never "attached". */
function honest(message: { input: string; images: Array<{ sha: string }> }, expected: string[]) {
  assert.ok(message.input.startsWith(BODY), "the Task's own text is the approved one");
  assert.deepEqual(message.images.map(image => image.sha), expected, "each picture arrived byte for byte");
  if (expected.length) assert.match(message.input, new RegExp(`附上了 ${expected.length} 张图`));
  else assert.doesNotMatch(message.input, /附上了/);
}

async function firstAttemptRefused(f: ReturnType<typeof scenario>, process: (r: RuntimeRunRecord) => Promise<boolean>) {
  await process(f.run);
  assert.equal(f.run.state, "unknown"); assert.equal(f.sent.length, 0, "the first attempt never started a Turn");
  assert.ok(f.run.preTurnProof?.inputHash);
  f.approve();
}
async function continueOnce(f: ReturnType<typeof scenario>, process: (r: RuntimeRunRecord) => Promise<boolean>) {
  await process(f.run);
  await process(f.run); await process(f.run);
  assert.equal(f.sent.length, 1, "one Turn for the continuation, however often it is polled after");
  assert.equal(f.sent[0]!.operationId, f.run.operationId, "the original operation");
  assert.equal(f.run.preTurnProof?.status, "attempting", "the approval was used once");
  return f.sent[0]!;
}
const hashes = (f: ReturnType<typeof scenario>) => f.visual.assetsManifest.map(item => item.contentHash);
/** What the claim recorded about how the input sent differs from the approved one. */
const sentInput = (f: ReturnType<typeof scenario>) => {
  if (f.change) assert.equal(f.change.approvedInputHash, f.run.preTurnProof!.inputHash);
  return f.change;
};

test("a. pictures attached when first refused, gone by the continuation: the message says they could not be attached, and the change is recorded", async () => {
  const f = scenario(); const process = await f.open();
  try {
    await firstAttemptRefused(f, process);
    await f.lose();
    const message = await continueOnce(f, process);
    honest(message, []);
    assert.match(message.input, /没能随消息带上/);
    const record = sentInput(f)!;
    assert.equal(record.inputHash, sha(message.input)); assert.notEqual(record.inputHash, f.run.preTurnProof!.inputHash);
    assert.deepEqual([record.pictures.kind, record.pictures.count], ["failed", 0]);
    assert.match(record.reason, /批准时.*附上 2 张.*这次.*取图出错/);
  } finally { await f.close(); }
});

test("b. pictures attached when first refused, a runtime that takes no images by the continuation: the message names the files, attaches none", async () => {
  const f = scenario(); const process = await f.open();
  try {
    await firstAttemptRefused(f, process);
    f.native.takesImages = false;
    const message = await continueOnce(f, process);
    honest(message, []);
    assert.match(message.input, /不能随消息收图，请按下面的本地路径打开/);
    const record = sentInput(f)!;
    assert.deepEqual([record.pictures.kind, record.pictures.count], ["named", 2]);
    assert.match(record.reason, /批准时.*附上 2 张.*这次.*不收图/);
  } finally { await f.close(); }
});

test("c. pictures missing when first refused, back by the continuation: they are attached, and the change is recorded", async () => {
  const f = scenario(); const process = await f.open();
  try {
    for (const item of f.visual.assetsManifest) f.unreadable.add(item.blobId);
    await firstAttemptRefused(f, process);
    f.unreadable.clear();
    const message = await continueOnce(f, process);
    honest(message, hashes(f));
    const record = sentInput(f)!;
    assert.deepEqual([record.pictures.kind, record.pictures.count], ["attached", 2]);
    assert.match(record.reason, /批准时.*取图出错.*这次.*附上 2 张/);
  } finally { await f.close(); }
});

test("d. pictures attached when first refused and still there: they are attached again, byte for byte, exactly as approved", async () => {
  const f = scenario(); const process = await f.open();
  try {
    await firstAttemptRefused(f, process);
    const message = await continueOnce(f, process);
    honest(message, hashes(f));
    assert.equal(sha(message.input), f.run.preTurnProof!.inputHash, "the approved input, unchanged");
    assert.equal(sentInput(f), undefined, "nothing differs, nothing to explain");
  } finally { await f.close(); }
});

test("the Task's own text changed after approval: the continuation does not start, and its approval is not used", async () => {
  const f = scenario(); const process = await f.open();
  try {
    await firstAttemptRefused(f, process);
    f.body = "任务正文：改成了别的。\n";
    await process(f.run); await process(f.run);
    assert.equal(f.sent.length, 0);
    assert.equal(f.run.preTurnProof?.status, "approved");
  } finally { await f.close(); }
});

test("e. an ordinary dispatch: pictures there go byte for byte and are counted; pictures failing go as words with none attached; one Turn each", async () => {
  for (const missing of [false, true]) {
    const f = scenario(); f.native.rejectResume = false; const process = await f.open();
    try {
      if (missing) for (const item of f.visual.assetsManifest) f.unreadable.add(item.blobId);
      await process(f.run); await process(f.run); await process(f.run);
      assert.equal(f.sent.length, 1); assert.equal(f.sent[0]!.operationId, f.run.operationId);
      honest(f.sent[0]!, missing ? [] : hashes(f));
      if (missing) assert.match(f.sent[0]!.input, /没能随消息带上/);
      assert.equal(f.run.inputHash, sha(f.sent[0]!.input), "the dispatch receipt is the text that went");
    } finally { await f.close(); }
  }
});

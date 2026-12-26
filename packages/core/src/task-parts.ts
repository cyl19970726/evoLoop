import { pullRequestUrl, type Task, type TaskProposal, type TaskRevision } from "@evoloop/contracts";
import { ArtifactReferenceError, parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import { maxParts, partTitle, partWords, type DeliveryPart, type PartKind, type TaskPart, type TaskPartInput } from "@evoloop/contracts/task-parts";

type Pictures = TaskRevision["visualEvidence"];
interface Piece { artifactRef: string; artifactRevision: string }
interface Candidate extends Piece { technicalResult: string; parts?: DeliveryPart[] | undefined }

/** The pieces a Task still wants: the ones written `without` are only kept to say why they are not. */
export const wantedParts = (parts: TaskPart[] | undefined): TaskPart[] => (parts ?? []).filter(part => !part.without);
/** What a Delivery has to bring. A drawing already fixed on the Task (改前截图和画稿) is not handed in again. */
export const partsToHandIn = (parts: TaskPart[] | undefined, pictures: Pictures): TaskPart[] =>
  wantedParts(parts).filter(part => part.kind !== "prototype" || !pictures?.affectsInterface);

/** The list as stored: each piece with its name. An empty list is no list. */
export function namedParts(written: TaskPartInput[]): TaskPart[] | undefined {
  const parts = written.map(part => ({ kind: part.kind, name: part.name ?? partWords[part.kind].title, ...(part.without && { without: part.without }) }));
  const twice = parts.find((part, index) => parts.findIndex(other => other.name === part.name) !== index);
  if (twice) throw new DomainError("TASK_PARTS_INVALID", `parts 里有两样都叫「${twice.name}」。各写一个 name，交的时候靠名字对。`);
  if (parts.filter(part => part.kind === "pull_request").length > 1)
    throw new DomainError("TASK_PARTS_INVALID", "parts 里只能有一个 PR。要两个 PR 的活，登记成两件任务。");
  return parts.length ? parts : undefined;
}
const plain = (parts: TaskPart[] | undefined) => (parts ?? []).map(({ kind, name, without }) => ({ kind, name, ...(without && { without }) }));
/** Whether two lists ask for the same, whoever asked. */
export const sameParts = (a: TaskPart[] | undefined, b: TaskPart[] | undefined): boolean => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/**
 * The pieces of a Task: what was written, or what its method page asks for. Worked out again only when the method, the list or 改不改页面
 * changed; any other change keeps the list as it is, so an old Task never gains a piece by being renamed. `page` is null when the Task
 * takes nothing from its page (a Flow has it, it only decides, the page names nothing).
 */
export function agreedParts(input: { written: TaskPartInput[] | undefined; prior: TaskPart[] | undefined; methodChanged: boolean;
  interface: boolean; interfaceChanged: boolean; page: { title: string; parts: PartKind[] } | null }): TaskPart[] | undefined {
  const { prior, page } = input, written = input.written && namedParts(input.written);
  if (!input.methodChanged && !input.interfaceChanged && (!input.written || sameParts(written, prior))) return prior;
  // A page that asks for anything also asks for the drawing when the Task changes what users see.
  const asked: PartKind[] = page?.parts.length ? [...new Set([...page.parts, ...(input.interface ? ["prototype" as const] : [])])] : [];
  // Not written: the page's pieces make way for the new page's, and what somebody asked for on their own stays.
  const kept = input.written ? plain(written) : plain(prior?.filter(part => !part.fromMethod || !input.methodChanged && (part.kind !== "prototype" || asked.includes("prototype"))));
  const missing = asked.filter(kind => !kept.some(part => part.kind === kind));
  if (input.written && missing.length)
    throw new DomainError("TASK_PARTS_INVALID", `方法「${page!.title}」默认要${missing.map(kind => partWords[kind].title).join("、")}，parts 里没写。${missing.map(kind =>
      kind === "prototype" && input.interface ? `改页面的任务画稿拿不掉，加上 ${JSON.stringify({ kind })}。`
        : `要${partWords[kind].title}就加上 ${JSON.stringify({ kind })}；不要，也写上，带原因：${JSON.stringify({ kind, without: "为什么不要" })}。`).join("")}`);
  const ofPage = asked.map(kind => kept.find(part => part.kind === kind) ?? { kind, name: partWords[kind].title });
  const parts: TaskPart[] = input.written ? kept : [...ofPage, ...kept.filter(part => !ofPage.includes(part))];
  if (parts.length > maxParts) throw new DomainError("TASK_PARTS_INVALID", `加上方法「${page?.title}」默认的，parts 有 ${parts.length} 样，最多 ${maxParts} 样。去掉几样，或者拆成两件任务。`);
  // One of a kind is the page's and any other of it is somebody's own: the one that was, in whatever order they stand by now, or else the first that was
  // not somebody's own before. What was there before the page asked for its kind stays when the page goes, unless the list was written anew together with
  // the method. A page edited since does not take the mark away; a drawing is the page's only while the Task changes what users see.
  const own = (part: TaskPart) => !(input.written && input.methodChanged) && !!prior?.some(old => !old.fromMethod && old.kind === part.kind && old.name === part.name);
  const ofThePage = new Set((Object.keys(partWords) as PartKind[]).flatMap(kind => {
    const these = parts.filter(part => part.kind === kind), was = input.methodChanged ? undefined : these.find(part => prior?.some(old => old.fromMethod && old.kind === kind && old.name === part.name));
    const one = kind === "prototype" && !input.interface ? undefined : was ?? (asked.includes(kind) ? these.find(part => !own(part)) : undefined);
    return one ? [parts.indexOf(one)] : [];
  }));
  return namedParts(parts)?.map((part, index) => ofThePage.has(index) ? { ...part, fromMethod: true as const } : part);
}

/** What a Task with pieces cannot be, said when it is registered or changed and not when it is handed in. */
export function taskPartsProblem(parts: TaskPart[] | undefined, task: { boundary: string | null | undefined; affectsInterface: boolean | undefined; flowName: string | null | undefined; decisionOnly?: boolean }): DomainError | null {
  if (!parts) return null;
  if (task.decisionOnly) return new DomainError("TASK_PARTS_UNSUPPORTED", "decision 任务没有交付，写不了 parts。");
  if (task.flowName) return new DomainError("TASK_PARTS_UNSUPPORTED",
    `这件任务由流转 ${task.flowName} 接走，带不了几样东西：流转只看提交号，只换文档再交会马上又被退回。去掉 parts，把要的东西写进验收；或者写明 consumer，由一个不在这条流转里的人来试。`);
  if (task.affectsInterface && parts.some(part => part.kind === "prototype" && part.without))
    return new DomainError("TASK_PARTS_INVALID", "改页面的任务，画稿拿不掉。去掉画稿那一样的 without。");
  if (task.boundary === "merged" && !wantedParts(parts).some(part => part.kind === "pull_request"))
    return new DomainError("TASK_PARTS_INVALID", '完成边界是合并（merged），parts 里却没有 PR，这样永远交不成。加上 {"kind":"pull_request"}；不交 PR 的活，completionBoundary 写 delivered 或 used。');
  return null;
}

const invalid = (message: string): never => { throw new DomainError("DELIVERY_PARTS_INVALID", message); };
function parsed(part: DeliveryPart, projectId: string) {
  try { return parseArtifactReference(part.artifactRef, part.artifactRevision, projectId); }
  catch (error) {
    if (error instanceof ArtifactReferenceError) throw new DomainError(error.code, `parts 里的${partTitle(part)}：${error.message}`);
    throw error;
  }
}
/** Where a piece is and in which version, to tell two apart; one that cannot be read is compared as written. */
function address(piece: Piece, projectId: string): string {
  let ref = piece.artifactRef;
  try {
    const read = parseArtifactReference(ref, piece.artifactRevision, projectId);
    ref = read.kind === "document" ? read.artifactRef.toLowerCase() : read.artifactRef;
  } catch { /* as written */ }
  return `${ref}\n${piece.artifactRevision.toLowerCase()}`;
}
const sameAddress = (a: Piece, b: Piece, projectId: string): boolean => address(a, projectId) === address(b, projectId);
/** The same address in one form, before anything is signed or stored. Afterwards it is kept and compared as it is. */
export const fixedParts = (parts: DeliveryPart[], projectId: string): DeliveryPart[] =>
  parts.map(part => ({ ...part, artifactRef: parsed(part, projectId).artifactRef }));

/** Every document beside the main piece is looked at as the main one is: there, at that revision, with that text. */
export async function assertPartDocuments(parts: DeliveryPart[], projectId: string,
  read: (documentId: string, revisionId: string) => Promise<{ contentHash: string; createdAt?: string } | null>, runEndedAt?: string | null): Promise<void> {
  for (const part of parts) {
    const ref = parsed(part, projectId);
    if (ref.kind !== "document") continue;
    const original = await read(ref.documentId, ref.revisionId);
    if (!original) throw new DomainError("ARTIFACT_DOCUMENT_NOT_FOUND", `parts 里的${partTitle(part)}：这个项目里没有这份文档的这一版。读一下那份文档，照它的文档号和版本号写。`);
    if (original.contentHash.toLowerCase() !== part.contentHash?.toLowerCase())
      throw new DomainError("ARTIFACT_HASH_MISMATCH", `parts 里的${partTitle(part)}：contentHash 要写那一版文档的 SHA-256。`);
    if (runEndedAt && original.createdAt && Date.parse(original.createdAt) > Date.parse(runEndedAt))
      throw new DomainError("DELIVERY_ARTIFACT_AFTER_RUN", `parts 里的${partTitle(part)}写于 ${original.createdAt}，晚于 Run 结束（${runEndedAt}）。` +
        "Run 之后补记只能交这个 Run 结束前已有的修订；新写的产物要按返工开新的 Run 交。");
  }
}

/**
 * Any address of a pull request, its checks tab and its diff too: /owner/repo/pull/7 and what stands under it, or the same behind an API's, a
 * download's or another site's prefix. Read as a browser reads it, so that another way of writing it is no way round. Wider than `pullRequestUrl`, which says
 * which pull request a merge is looked up for.
 */
const ofPullRequest = (ref: string): boolean => {
  if (pullRequestUrl(ref)) return true;
  if (!URL.canParse(ref.trim())) return false;
  let path = new URL(ref.trim()).pathname;
  try { path = decodeURIComponent(path); } catch { /* read as it stands */ }
  return /^(?:\/github|.*\/github\.com|\/raw|(?:.*\/https?:\/[^/]+)?(?:\/api\/v\d+)?(?:\/repos)?)?\/[^/]+\/[^/]+\/pulls?\/[1-9]\d*(?![\w-])/i.test(path.replace(/\/{2,}/g, "/"));
};
const fits = (kind: PartKind, piece: Piece, projectId: string): boolean => {
  if (kind === "pull_request") return !!pullRequestUrl(piece.artifactRef) && /^[a-f0-9]{40}$/i.test(piece.artifactRevision);
  let ref: string;
  try { ref = parseArtifactReference(piece.artifactRef, piece.artifactRevision, projectId).kind; } catch { return false; }
  return kind === "link" ? ref === "web" && !ofPullRequest(piece.artifactRef) : ref === "document";
};
/** Which wanted piece the main one is, and which are missing. The main piece takes the first of its kind that no name in `parts` claims. */
export function matchParts(wanted: TaskPart[], delivery: Piece & { parts?: DeliveryPart[] | undefined }, projectId: string): { main: TaskPart | null; missing: TaskPart[] } {
  const left = wanted.filter(part => !delivery.parts?.some(given => given.name === part.name));
  const main = left.find(part => fits(part.kind, delivery, projectId)) ?? null;
  return { main, missing: left.filter(part => part !== main) };
}

/**
 * Refuses a Delivery that says it is done and lacks a piece its Task asks for, and one whose extra pieces are not what they are called.
 * Whether a piece is any good is for whoever tries it. Nothing is asked of a Delivery that says it failed, but what it brings is still checked.
 */
export async function assertDeliveryParts(reader: Reader, task: Task, delivery: Candidate): Promise<void> {
  const proposal = await reader.getTaskProposal(task.id);
  const given = delivery.parts ?? [];
  if (given.length && proposal?.flowName)
    throw new DomainError("TASK_PARTS_UNSUPPORTED", `这件任务在流转 ${proposal.flowName} 里，流转只看提交号，交付不带 parts。别的东西写进 PR 或 technicalEvidence。`);
  if ((given.length || proposal?.parts) && ofPullRequest(delivery.artifactRef) && !pullRequestUrl(delivery.artifactRef))
    invalid(`主件是 PR 里的一页（${delivery.artifactRef.slice(0, 200)}），这样查不到它合没合。artifactRef 写 PR 自己的网址，artifactRevision 写 40 位完整提交。`);
  // Read the way the pages read it, as it is kept: they show the pull request of that number, and not what was handed in. "#7" is no address at all.
  const written = delivery.artifactRef.trim(), taken = pullRequestNumberOf(URL.canParse(written) ? new URL(written).href : written) ?? pullRequestNumberOf(written);
  if ((given.length || proposal?.parts) && taken !== null && !pullRequestUrl(written) && !written.startsWith("#"))
    invalid(`主件的地址里有“/pull/${taken}”，会被当成 PR ${taken}，真交的东西就看不到了。换一个地址，或者把它放进 parts，主件交别的。`);
  given.forEach((part, index) => {
    if (given.findIndex(other => other.name === part.name) !== index) invalid(`parts 里有两样都叫「${part.name}」。各写一个名字。`);
    if (part.kind === "pull_request" || ofPullRequest(part.artifactRef))
      invalid(`parts 里的「${part.name}」是一个 PR。PR 只能当主件：写在 artifactRef，artifactRevision 写 40 位完整提交；别的东西才放进 parts。`);
    if (!fits(part.kind, part, task.projectId)) {
      parsed(part, task.projectId); // Its own words first, when the address itself is wrong.
      invalid(`parts 里的${partTitle(part)}写得不对：要${partWords[part.kind].handIn}。`);
    }
    if (part.kind !== "link" && !part.contentHash) invalid(`parts 里的${partTitle(part)}要写 contentHash（那一版文档的 SHA-256）。`);
    // One thing cannot stand for two: whoever tries it would be sent to the same place for both.
    const same = [delivery, ...given.slice(0, index)].findIndex(other => sameAddress(other, part, task.projectId));
    if (same >= 0) invalid(`parts 里的「${part.name}」和${same ? `「${given[same - 1]!.name}」` : "主件"}是同一份，算不了两样。每一样交它自己的那一份。`);
  });
  if (delivery.technicalResult !== "passed" || !proposal?.parts) return;
  const revision = await reader.getTaskRevision(task.id, task.currentRevisionId);
  const wanted = partsToHandIn(proposal.parts, revision?.visualEvidence);
  for (const part of wanted) {
    const same = given.find(other => other.name === part.name);
    if (same && same.kind !== part.kind) invalid(`任务要的「${part.name}」是${partWords[part.kind].title}，交的写成了${partWords[same.kind].title}。`);
  }
  const { main, missing } = matchParts(wanted, delivery, task.projectId);
  if (!missing.length) return;
  const unmatched = given.filter(part => !proposal.parts!.some(other => other.name === part.name));
  throw new DomainError("DELIVERY_PARTS_MISSING", `还缺 ${missing.length} 样：${missing.map(partTitle).join("、")}。` +
    missing.map(part => part.kind === "pull_request" ? `PR ${partWords.pull_request.handIn}。`
      : `${partTitle(part)}放进 parts：${JSON.stringify({ kind: part.kind, name: part.name, ...(part.kind === "link" ? { artifactRef: "网址", artifactRevision: "版本或日期" }
        : { artifactRef: "document:文档号@版本号", artifactRevision: "版本号", contentHash: "那一版的 SHA-256" }) })}。`).join("") +
    (main ? `主件算作${partTitle(main)}${missing.some(part => fits(part.kind, delivery, task.projectId)) ? `；不是的话，主件换成${main.name === partWords[main.kind].title ? main.name : `「${main.name}」`}，这一份挪进 parts，名字写对` : ""}。` : "") +
    (unmatched.length ? `parts 里的${unmatched.map(part => `「${part.name}」`).join("、")}不在任务要的名字里，名字要照抄。` : "") +
    "这一次还没做成，就照实写 technicalResult: failed。");
}

type Fingerprint = Piece & { contentHash: string; parts?: DeliveryPart[] | undefined };
/** Whether two Deliveries bring the same pieces, in whatever order, under whatever name, and whichever of them is the main one. */
export function samePieces(a: Fingerprint, b: Fingerprint, projectId: string): boolean {
  type Known = Piece & { contentHash?: string | undefined };
  // A link beside the main piece may leave its fingerprint out, so it only tells two apart that both say one.
  const same = (one: Known, other: Known) => sameAddress(one, other, projectId) &&
    (!one.contentHash || !other.contentHash || one.contentHash.toLowerCase() === other.contentHash.toLowerCase());
  // No two pieces of one Delivery have the same address (assertDeliveryParts), so each finds at most its own.
  const all = (these: Known[], those: Known[]) => these.length === those.length && these.every(piece => those.some(other => same(piece, other)));
  // The main piece is known by its fingerprint: the same commit under another address of the pull request is the same commit.
  const sameMain = a.artifactRevision.toLowerCase() === b.artifactRevision.toLowerCase() && a.contentHash.toLowerCase() === b.contentHash.toLowerCase();
  return sameMain && all(a.parts ?? [], b.parts ?? []) || all([a, ...a.parts ?? []], [b, ...b.parts ?? []]);
}

/** Every piece of one Delivery, the main one first, with who looks at each. Null when it is a single thing and nobody asked for more. */
export function deliveredPieces(proposal: Pick<TaskProposal, "parts"> | null, pictures: Pictures, delivery: Piece & { projectId: string; contentHash: string; parts?: DeliveryPart[] | undefined }) {
  if (!proposal?.parts && !delivery.parts) return null;
  const main = matchParts(partsToHandIn(proposal?.parts, pictures), delivery, delivery.projectId).main;
  const kind = main?.kind ?? (["pull_request", "document", "link"] as const).find(item => fits(item, delivery, delivery.projectId));
  const { artifactRef, artifactRevision, contentHash } = delivery;
  return [{ ...(kind && { kind }), name: main?.name ?? (kind ? partWords[kind].title : "主件"), main: true, artifactRef, artifactRevision, contentHash, ...(kind && { checkedBy: partWords[kind].checkedBy }) },
    ...(delivery.parts ?? []).map(part => ({ ...part, checkedBy: partWords[part.kind].checkedBy }))];
}

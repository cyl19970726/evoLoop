import type { WorkspaceEntry, WorkspaceMessage, WorkspaceRecord, WorkspaceTurn } from "@evoloop/contracts/session-timeline";

/** Exact source identity survives sender enrichment; never infer it from text or time. */
export const workspaceEntryKey = (entry: WorkspaceEntry): string => entry.turnId && entry.nativeItemId
  ? `native:${entry.turnId}\0${entry.nativeItemId}` : entry.order?.key ?? entry.id;

function preferredEntry(prior: WorkspaceEntry, next: WorkspaceEntry): WorkspaceEntry {
  const resolved = prior.kind === "message" && prior.role === "input" && prior.nativeItemId !== null && prior.origin !== null;
  const unresolved = next.nativeKind === "userMessage" && (next.kind === "notice" && next.origin === null && !next.inputBindingIssue
    || next.kind === "message" && next.role === "input" && next.author.kind === "native");
  // A later conflict or duplicate is evidence, even when an earlier read could link the Item.
  if (resolved && !prior.inputBinding && (unresolved || next.kind === "message" && next.inputBinding === "unchecked")) return prior;
  const terminal = prior.nativeItemId !== null && (prior.kind === "message" || prior.kind === "tool" || prior.nativeKind === "imageGeneration")
    && ["completed", "failed", "interrupted", "declined"].includes(prior.state);
  if (terminal && next.state === "running" && !(prior.kind === "message" && prior.inputBinding)) return prior;
  if (prior.kind === "message" && next.kind === "message") {
    if (!prior.truncated && next.truncated && prior.state !== "running" && next.state !== "running" && prior.body.startsWith(next.body))
      return { ...next, body: prior.body, truncated: false };
    if (prior.state === "running" && next.state === "running" && prior.body.length > next.body.length && prior.body.startsWith(next.body))
      return { ...next, body: prior.body, truncated: prior.truncated || next.truncated };
  }
  return next;
}

/** A list that is not a list is empty: the client checks the shapes (shared/sessionShapes.ts), and this is the second line, so a bad value never reaches a spread. */
const asList = <T>(value: readonly T[] | null | undefined): readonly T[] => Array.isArray(value) ? value : [];

function uniqueEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  const result = new Map<string, WorkspaceEntry>();
  for (const entry of asList(entries)) {
    const key = workspaceEntryKey(entry), prior = result.get(key);
    const repeatedFullMessage = prior?.kind === "message" && entry.kind === "message" && prior.id === entry.id
      && prior.state === entry.state && prior.state !== "running" && !prior.truncated
      && prior.inputBinding === entry.inputBinding && !(prior.origin === null && entry.origin !== null);
    result.set(key, repeatedFullMessage ? prior : prior ? preferredEntry(prior, entry) : entry);
  }
  return [...result.values()];
}

/** Merge canonical pages around shared identities. beforeKey is the requested source cursor's boundary. */
export function mergeWorkspaceEntries(previous: WorkspaceEntry[], incoming: WorkspaceEntry[], older = false,
  beforeKey?: string | null): WorkspaceEntry[] {
  const prior = uniqueEntries(previous), next = uniqueEntries(incoming);   // both tolerate a non-list
  const replacements = new Map(next.map(entry => [workspaceEntryKey(entry), entry]));
  const result = prior.map(entry => replacements.has(workspaceEntryKey(entry))
    ? preferredEntry(entry, replacements.get(workspaceEntryKey(entry))!) : entry);
  const existing = new Set(prior.map(workspaceEntryKey));
  let pending: WorkspaceEntry[] = [];
  for (const entry of next) {
    const key = workspaceEntryKey(entry);
    if (!existing.has(key)) { pending.push(entry); continue; }
    if (pending.length) {
      const index = result.findIndex(item => workspaceEntryKey(item) === key);
      result.splice(index, 0, ...pending); pending = [];
    }
  }
  if (pending.length) {
    const boundary = beforeKey == null ? -1 : result.findIndex(entry => workspaceEntryKey(entry) === beforeKey);
    const hasOverlap = next.some(entry => existing.has(workspaceEntryKey(entry)));
    const index = boundary >= 0 ? boundary : older && beforeKey === undefined && !hasOverlap ? 0 : result.length;
    result.splice(index, 0, ...pending);
  }
  const originalResponses = new Set(result.filter(entry => entry.kind === "message" && entry.role === "assistant"
    && entry.nativeItemId !== null && entry.origin?.kind === "message").map(entry => entry.origin!.id));
  // A change the model wrote at and gave up: nothing of it was done.
  const givenUp = (entry: WorkspaceEntry) => entry.kind === "tool" && !!entry.onlyWritten && entry.state !== "running";
  return result.filter(entry => !givenUp(entry) && (!entry.id.startsWith("message-response:") || entry.origin?.kind !== "message" || !originalResponses.has(entry.origin.id)));
}

/**
 * A tool whose Turn has ended is not running; a running tool with no Turn, or of a Turn whose state is unknown, is not confirmed either.
 * The native source often never records the end of a tool of a Turn that was interrupted (or ended while
 * the tool was still open), so the entry stays "running" forever; shown as it is, an interrupted Turn would say "正在进行" next to "这一轮已中断".
 * Such a tool becomes "unknown" (结果未确认): neither finished nor failed, which is all that is known. A tool of a Turn still running, or of a
 * Turn this read does not know, is left as it is.
 */
export function settleEndedTools(entries: WorkspaceEntry[], turns: readonly Pick<WorkspaceTurn, "id" | "state">[]): WorkspaceEntry[] {
  const ended = new Set(turns.filter(turn => ["completed", "failed", "interrupted"].includes(turn.state)).map(turn => turn.id));
  const unknownTurn = new Set(turns.filter(turn => turn.state === "unknown").map(turn => turn.id));
  let changed = false;
  const settled = entries.flatMap(entry => {
    // A picture being drawn is work of the same kind, though it is kept as a notice.
    if (entry.kind !== "tool" && !(entry.kind === "notice" && entry.nativeKind === "imageGeneration") || entry.state !== "running") return entry;
    // Nothing says this tool belongs to a Turn that is running: without a Turn, or in a Turn of unknown state, "进行中" would be an assertion nobody made.
    if (entry.turnId && !ended.has(entry.turnId) && !unknownTurn.has(entry.turnId)) return entry;
    changed = true;
    // Of a change that was only being written nothing was done.
    return entry.kind === "tool" && entry.onlyWritten ? [] : { ...entry, state: "unknown" as const };
  });
  return changed ? settled : entries;
}

export function mergeWorkspaceTurns(previous: WorkspaceTurn[], incoming: WorkspaceTurn[]): WorkspaceTurn[] {
  const next = new Map(asList(previous).map(turn => [turn.id, turn]));
  for (const turn of asList(incoming)) {
    const prior = next.get(turn.id);
    const terminal = prior && ["completed", "failed", "interrupted", "declined"].includes(prior.state);
    next.set(turn.id, prior ? { ...prior, ...turn, startedAt: turn.startedAt ?? prior.startedAt,
      completedAt: turn.completedAt ?? prior.completedAt,
      // A later read without usage never erases usage already reported for this Turn.
      usage: turn.usage ?? prior.usage ?? null,
      state: terminal && ["running", "pending", "unknown"].includes(turn.state) ? prior.state : turn.state,
    } : turn);
  }
  return [...next.values()];
}

/** Unbound saved inputs use occurrence time only as an insertion anchor. Native items keep their order. */
export function workspaceReadingOrder(entries: WorkspaceEntry[], pending: WorkspaceMessage[]): WorkspaceEntry[] {
  const inputs = new Set(entries.filter(entry => entry.kind === "message" && entry.role === "input" && entry.origin?.kind === "message")
    .map(entry => entry.origin!.id));
  const ids = new Set(entries.map(entry => entry.id));
  const result = [...entries];
  const saved = [...pending].sort((a, b) => a.occurredAt && b.occurredAt ? a.occurredAt.localeCompare(b.occurredAt) : 0);
  for (const message of saved) {
    if (ids.has(message.id) || message.origin?.kind === "message" && inputs.has(message.origin.id)) continue;
    const sameTurn = message.turnId ? result.findIndex(entry => entry.turnId === message.turnId) : -1;
    const byTime = sameTurn < 0 && message.occurredAt
      ? result.findIndex(entry => entry.occurredAt !== null && entry.occurredAt > message.occurredAt!) : -1;
    const index = sameTurn >= 0 ? sameTurn : byTime;
    if (index >= 0) result.splice(index, 0, message); else result.push(message);
    ids.add(message.id);
  }
  return result;
}

type ReasoningEntry = Extract<WorkspaceEntry, { kind: "reasoning" }>;
export type WorkspaceReadingGroup = { kind: "entry"; entry: WorkspaceEntry }
  /** `thoughts`: the reasoning that came right before a step of the group, by that step's id (drawing ChatSteps 5: a thought is a line among the steps). */
  | { kind: "tools"; id: string; entries: Extract<WorkspaceEntry, { kind: "tool" }>[]; thoughts: Map<string, ReasoningEntry[]> }
  | { kind: "images"; id: string; entries: WorkspaceRecord[] }
  | { kind: "reasoning"; id: string; turnId: string | null; entries: ReasoningEntry[] };
/**
 * Reading groups in record order. Reasoning stays where the records put it: consecutive reasoning of one Turn is one group, and reasoning between two
 * steps of the same Turn belongs to the steps' group, in front of the step it precedes. Reasoning never joins another Turn's group.
 */
export function workspaceReadingGroups(entries: WorkspaceEntry[]): WorkspaceReadingGroup[] {
  const groups: WorkspaceReadingGroup[] = [];
  let images: Extract<WorkspaceReadingGroup, { kind: "images" }> | null = null;
  // Reasoning that follows a group of steps and has not met a step of the same Turn yet.
  let waiting: ReasoningEntry[] = [];
  const flush = () => {
    if (!waiting.length) return;
    groups.push({ kind: "reasoning", id: waiting[0]!.id, turnId: waiting[0]!.turnId, entries: waiting });
    waiting = [];
  };
  for (const entry of entries) {
    if (entry.kind === "notice" && entry.nativeKind === "imageView") {
      flush();
      if (images && entry.turnId !== null && images.entries[0]!.turnId === entry.turnId) images.entries.push(entry);
      else {
        images = { kind: "images", id: entry.id, entries: [entry] };
        groups.push(images);
      }
      continue;
    }
    images = null;
    const last = groups.at(-1);
    if (entry.kind === "reasoning") {
      if (waiting.length && waiting[0]!.turnId !== entry.turnId) flush();
      if (waiting.length) { waiting.push(entry); continue; }
      if (last?.kind === "tools" && entry.turnId !== null && last.entries.at(-1)!.turnId === entry.turnId) { waiting.push(entry); continue; }
      if (last?.kind === "reasoning" && entry.turnId !== null && last.turnId === entry.turnId) { last.entries.push(entry); continue; }
      groups.push({ kind: "reasoning", id: entry.id, turnId: entry.turnId, entries: [entry] });
      continue;
    }
    if (entry.kind === "tool") {
      const open = waiting.length && last?.kind === "tools" && entry.turnId !== null && last.entries.at(-1)!.turnId === entry.turnId ? last : null;
      if (open) { open.thoughts.set(entry.id, waiting); waiting = []; open.entries.push(entry); continue; }
      flush();
      if (last?.kind === "tools" && entry.turnId !== null && last.entries.at(-1)!.turnId === entry.turnId) last.entries.push(entry);
      else groups.push({ kind: "tools", id: entry.id, entries: [entry], thoughts: new Map() });
      continue;
    }
    flush();
    groups.push({ kind: "entry", entry });
  }
  flush();
  return groups;
}

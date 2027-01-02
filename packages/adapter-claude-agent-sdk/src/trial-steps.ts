import { relative } from "node:path";
import type { CapabilityTrialTurn, RuntimeBinding, RuntimeHistoryItem } from "@evoloop/contracts/runtime";
import type { WorkspaceEntry, WorkspaceFileChange, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { endOf, keptCommand, mayMove, textOf, type CommandText, type LedgerCommand } from "./command.js";
import { entryOfItem } from "./workspace.js";

type Step = NonNullable<NonNullable<CapabilityTrialTurn["review"]>["step"]>;
interface Open { moved: boolean; item: RuntimeHistoryItem; tool: unknown; position: number; command?: LedgerCommand; input: Record<string, unknown> }
const text = (value: unknown): string => typeof value === "string" ? value : "";
const lines = (value: string): string[] => value ? value.replace(/\n$/, "").split("\n") : [];

/** The lines a read gave back, by the numbers Claude Code puts before them; null when they have none. */
function linesIn(content: unknown): { from: number; to: number } | null {
  let from = 0, to = 0;
  for (const row of textOf(content).split("\n")) { const n = Number(/^\s*(\d+)[→\t]/.exec(row)?.[1] ?? 0); if (!n || to && n !== to + 1) break; from ||= n; to = n; }
  return from ? { from, to } : null;
}

/**
 * What Claude does in a Turn outside every Session, told step by step in the shape a Session's steps have. Such a Turn has no ledger, so what a tool
 * was given is only known here: the file it read, and the change it made.
 */
export class TrialSteps {
  private readonly open = new Map<string, Open>();
  private position = 0;
  /** It may not be where it began any more: where its commands run is not known from then on. */
  private moved = false;
  private readonly binding: RuntimeBinding;
  constructor(private readonly cwd: string, private readonly turnId: string, private readonly words: CommandText, private readonly step: Step) {
    this.binding = { sessionId: turnId, roleId: "", projectId: "", authorizationScope: "", cwd, nativeThreadId: turnId, nativeSessionId: turnId } as unknown as RuntimeBinding;
  }
  /** Whoever listens cannot break the Turn. */
  private tell(item: RuntimeHistoryItem, position: number, running: boolean, command?: LedgerCommand, more: object = {}, known: Parameters<Step>[1] = {}): void {
    const at = new Date().toISOString(), entry = entryOfItem(this.binding, { turnId: this.turnId, input: "", operationId: null, startedAt: at } as unknown as Parameters<typeof entryOfItem>[1], item, position, running ? "running" : "completed", at, item.id, command, true);
    this.step({ ...entry, occurredAt: entry.occurredAt ?? at, ...more } as WorkspaceEntry, known);
  }
  assistant(parts: readonly unknown[]): void {
    for (const value of parts) try {
      const part = value as { type?: unknown; id?: unknown; name?: unknown; text?: unknown; thinking?: unknown; input?: unknown }, position = ++this.position;
      if (part.type === "text" && text(part.text).trim()) this.tell({ id: `text-${position}`, type: "agentMessage", text: text(part.text) }, position, false);
      else if (part.type === "thinking" || part.type === "redacted_thinking") this.tell({ id: `thinking-${position}`, type: "reasoning", text: text(part.thinking), redacted: part.type === "redacted_thinking" }, position, false);
      else if (part.type === "tool_use" && typeof part.id === "string") {
        const input = (part.input ?? {}) as Record<string, unknown>, item = { id: part.id, type: "toolCall", name: part.name } as RuntimeHistoryItem;
        const command: LedgerCommand | undefined = part.name === "Bash" && text(input.command) ? { ...keptCommand(text(input.command), this.words), startedAt: new Date().toISOString(), end: null } : undefined;
        this.open.set(part.id, { moved: this.moved, item, tool: part.name, position, input, ...(command ? { command } : {}) });
        this.tell(item, position, true, command, command ? {} : this.given(part.name, input, false));
        if (mayMove(part.name, text(input.command).replaceAll(`cd ${this.cwd} `, ""))) this.moved = true;
      }
    } catch { /* an observer */ }
  }
  async results(message: { message?: { content?: unknown }; tool_use_result?: unknown }): Promise<void> {
    const content: unknown[] = Array.isArray(message.message?.content) ? message.message.content : [];
    for (const value of content) try {
      const result = value as { type?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown }, open = result.type === "tool_result" ? this.open.get(text(result.tool_use_id)) : undefined;
      if (!open) continue;
      this.open.delete(open.item.id);
      if (open.command) {
        open.command.end = { ...await endOf(result, content.length === 1 ? message.tool_use_result : undefined, this.words), at: new Date().toISOString() };
        this.tell(open.item, open.position, false, open.command, {}, { cwd: open.moved ? null : this.cwd });
      } else {
        const given = this.given(open.tool, open.input, true), file = open.tool === "Read" && result.is_error !== true ? given.preview : undefined, lines = file ? linesIn(result.content) : null;
        this.tell(open.item, open.position, false, undefined, { ...given, ...(result.is_error === true ? { state: "failed" } : {}) }, file && lines ? { shown: { file, ...lines } } : {});
      }
    } catch { /* an observer */ }
  }
  /** The file a tool was given, named as the other engine's steps name it. */
  private given(tool: unknown, input: Record<string, unknown>, over: boolean): Partial<WorkspaceTool> {
    const file = text(input.file_path) || text(input.notebook_path), path = file && relative(this.cwd, file);
    if (!path || path.startsWith("..")) return {};
    if (tool === "Read") return { name: "Read file", summary: `Read file ${path}`, preview: path };
    if (!["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(String(tool))) return {};
    const edits = Array.isArray(input.edits) ? input.edits as Record<string, unknown>[] : [input];
    const diff = edits.map(edit => [...lines(text(edit.old_string)).map(line => `-${line}`), ...lines(text(edit.new_string) || text(input.content) || text(input.new_source)).map(line => `+${line}`)].join("\n")).join("\n@@\n");
    const rows = diff.split("\n"), changed: WorkspaceFileChange = { path, kind: "update", added: rows.filter(row => row.startsWith("+")).length, removed: rows.filter(row => row.startsWith("-")).length, diff };
    return { nativeKind: "fileChange", name: "File change", summary: `Changed ${path}`, preview: path, ...(over ? { files: [changed], changeTotals: { files: 1, added: changed.added, removed: changed.removed }, detailAvailable: true, detailReason: null, detail: { input: null, output: null, error: null, resources: [] } } : {}) };
  }
}

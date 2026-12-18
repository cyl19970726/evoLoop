import * as React from "react";
import { Info, Slash, Sparkles, Square } from "lucide-react";
import { cn } from "../lib/cn";
import { Button } from "./button";
import { Icon } from "./icon";

/* The agent page composer. Enter sends; while a turn runs the message is queued (or added to the turn where the
   runtime supports it — the caller decides, says so with `sendMode` and in `meta`). Cmd/Ctrl+Enter queues for the
   next turn when the caller handles `onQueue`. Typing / opens skills and commands; typing @ picks another agent to
   send this message to as well. */

export interface ComposerCommand {
  id: string;
  /** Chinese name shown first. */
  name: string;
  description?: string | undefined;
  /** The original name (skill name or /command), shown small on the right. */
  slug: string;
  kind: "skill" | "command";
  /** Why this item cannot be used now. It stays in the menu, dimmed with this reason, and cannot be picked: "/" never answers with nothing. */
  unavailable?: string | undefined;
}

export interface ComposerAgent {
  id: string;
  name: string;
  /** For example 空闲, 运行中 · 验收任务页截图. */
  state: string;
  avatar?: React.ReactNode | undefined;
  /** Idle agents receive at once; busy ones queue. */
  delivery: "now" | "queued";
  /** System agents (统筹) are listed after a divider. */
  system?: boolean | undefined;
}

export interface ComposerAttachment {
  id: string;
  label: string;
  /** `paste`: a long text pasted into the box and kept beside it (the chip opens it with `onOpenAttachment`). */
  kind: "task" | "document" | "skill" | "paste";
}

export type ComposerMenu = { kind: "command"; query: string; start: number } | { kind: "mention"; query: string; start: number } | null;

/** Which menu the text before the caret asks for: "/" at the very start, or "@" after a space or at the start. */
export function composerMenu(value: string, caret: number = value.length): ComposerMenu {
  const before = value.slice(0, caret);
  const slash = /^\/(\S*)$/.exec(before);
  if (slash) return { kind: "command", query: slash[1] ?? "", start: 0 };
  const at = /(^|\s)@([^\s@]*)$/.exec(before);
  if (at) return { kind: "mention", query: at[2] ?? "", start: before.length - (at[2]?.length ?? 0) - 1 };
  return null;
}

/** Case-insensitive match on any of the given fields. */
export function matchQuery(query: string, ...fields: (string | undefined)[]) {
  const q = query.trim().toLowerCase();
  return q === "" || fields.some(field => field?.toLowerCase().includes(q));
}

/** What Enter does with the text: start or send (`send`), add to the running turn (`steer`), or wait for the next turn (`queue`). */
export type ComposerSendMode = "send" | "steer" | "queue";
const sendLabels: Record<ComposerSendMode, string> = { send: "发送", steer: "补充到这一轮", queue: "发送，排到下一轮" };

export interface ComposerProps {
  value: string;
  /** `inputType` is the browser's own (insertText, insertFromPaste, insertFromDrop, deleteContentBackward …) when the change came from the box. */
  onChange: (value: string, inputType?: string) => void;
  /** Sends the current text (Enter or the send button); the caller clears `value` once the message is saved. */
  onSend: (value: string) => void;
  /** Cmd/Ctrl+Enter: queue the text for the next turn. Without it Cmd/Ctrl+Enter does nothing; see `onQueueUnavailable`. */
  onQueue?: ((value: string) => void) | undefined;
  /** Cmd/Ctrl+Enter was pressed while nothing can be queued: the caller says why. */
  onQueueUnavailable?: (() => void) | undefined;
  /** Names what Enter does; defaults to `queue` while running and `send` otherwise. */
  sendMode?: ComposerSendMode | undefined;
  /** A send is in flight: keys and the send button wait, the text stays editable. */
  busy?: boolean | undefined;
  /** Accessible name of the text box. */
  label?: string | undefined;
  /** ID of an explanation associated with the text box. */
  descriptionId?: string | undefined;
  maxLength?: number | undefined;
  /** Stops the current turn. The stop button shows while `running` and the box is empty. */
  onStop?: (() => void) | undefined;
  running?: boolean | undefined;
  placeholder?: string | undefined;
  /** Chips above the text: referenced tasks and documents, and a chosen skill. */
  attachments?: ComposerAttachment[] | undefined;
  onRemoveAttachment?: ((id: string) => void) | undefined;
  /** The + button: attach a task, document or file. */
  onAttach?: (() => void) | undefined;
  commands?: ComposerCommand[] | undefined;
  /** One line at the top of the "/" menu about where its skills stand: still loading, none for this role, or unreadable. */
  commandStatus?: string | undefined;
  /** Under @: the agents are being read, or could not be (shown instead of a menu with nothing in it). */
  agentStatus?: string | undefined;
  onPickCommand?: ((command: ComposerCommand) => void) | undefined;
  agents?: ComposerAgent[] | undefined;
  onPickAgent?: ((agent: ComposerAgent) => void) | undefined;
  /** One line under the box that is always shown: what will happen to the message, or why something cannot be done now. */
  meta?: React.ReactNode | undefined;
  /**
   * Plain hints (the model, context use, keys) for a page whose drawing has no line under the box: from 760px wide they take no room (laid over the
   * space below the composer) and show while the composer holds the focus, so showing them never moves a button under a click. Narrower (a phone,
   * with no Esc key and little height) they are not shown. A screen reader reads them in place either way.
   */
  hints?: React.ReactNode | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  /** Which skills the menu lists, for the heading, for example 功能开发可用. */
  skillScope?: string | undefined;
  /**
   * Two named send buttons instead of the one arrow: the first runs `onSend` (Enter), the second `onQueue` (Cmd/Ctrl+Enter).
   * Used where the person must see which of two ways the message goes; the keys stay as they are.
   */
  splitSend?: { sendLabel: string; queueLabel: string; sendWay?: "insert" | "queue"; queueWay?: "insert" | "queue" } | undefined;
  /**
   * The page's own send row in place of the round send key (and of `splitSend`): for example why a way is closed, a secondary way and the primary
   * way as named buttons. Enter still runs `onSend`; the buttons call the page's own handlers with the controlled `value`.
   */
  actions?: React.ReactNode | undefined;
  /** A file or image was pasted into the box: the caller says it was not sent (the text part is pasted as usual). */
  onPasteFiles?: ((files: File[]) => void) | undefined;
  /** Text was pasted: return true when the page took it (a long text kept as a chip beside the box), and the box then does not insert it. */
  onPasteText?: ((text: string, selection: { start: number; end: number }) => boolean) | undefined;
  /** A chip was pressed (to read a pasted text). */
  onOpenAttachment?: ((id: string) => void) | undefined;
  /** A status beside the label above the text, for example 草稿存在这台设备上 · 12:41. Short, with its own controls. */
  status?: React.ReactNode | undefined;
  /** One line above the box (for example that a pasted or dropped file was not sent); the person can close it. */
  notice?: { text: string; onDismiss: () => void } | undefined;
  /** A file is being dragged over the page: the box shows that nothing can be dropped here. */
  fileDrag?: boolean | "accept" | undefined;
  /** A small line above the text, for example 发给功能开发 (the drawing's card). Clicking it puts the caret in the box. */
  heading?: React.ReactNode | undefined;
  /** How many lines the empty box shows on a window of ordinary height; it still grows with the text. A short window (under 860px
   *  high) keeps one line and puts the tool row beside the text, so the conversation above keeps its room. */
  rows?: number | undefined;
  /** Small controls in the row under the text, left of the send button, for example 关联一项任务. Only controls that work belong here. */
  tools?: React.ReactNode | undefined;
  /** Always in the tool row before the send key, never moved up beside the label on a short window (so it adds no line there): the paperclip. */
  lead?: React.ReactNode | undefined;
  /** Inside the box, above the text: what goes with the message (the pictures and files being sent), as the drawing has them (ChatImages). */
  inside?: React.ReactNode | undefined;
}

type MenuItem = { type: "command"; item: ComposerCommand } | { type: "agent"; item: ComposerAgent };

export function Composer({
  value, onChange, onSend, onQueue, onQueueUnavailable, sendMode, splitSend, actions, busy, label = "消息", descriptionId, maxLength, onStop, running, placeholder = "发消息，/ 调用技能，@ 转给其他智能体",
  attachments = [], onRemoveAttachment, onAttach, commands = [], commandStatus, agentStatus, onPickCommand, agents = [], onPickAgent, meta, hints, disabled, className, skillScope,
  onPasteFiles, onPasteText, onOpenAttachment, status, notice, fileDrag, heading, rows = 1, tools, lead, inside,
}: ComposerProps) {
  // Two text buttons leave too little room beside the input on a phone.
  const keepInputRow = splitSend && onQueue;
  // Named action buttons (and the line beside them) are wider than a round key: with them the box keeps its own full row at every height.
  const ownRow = !!actions;
  const mode: ComposerSendMode = sendMode ?? (running ? "queue" : "send");
  const textarea = React.useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = React.useState<number | null>(null);
  const [active, setActive] = React.useState(0);
  const [dismissed, setDismissed] = React.useState<string | null>(null);
  const listId = React.useId();
  const boxId = React.useId();

  const menu = dismissed === value ? null : composerMenu(value, caret ?? value.length);
  const items: MenuItem[] = menu?.kind === "command"
    ? commands.filter(command => matchQuery(menu.query, command.name, command.slug, command.description)).map(item => ({ type: "command" as const, item }))
    : menu?.kind === "mention"
      ? agents.filter(agent => matchQuery(menu.query, agent.name)).map(item => ({ type: "agent" as const, item }))
      : [];
  // "/" always answers: with matches, with unavailable commands and their reasons, or with a line saying nothing matches.
  // "@" answers as "/" does: with matches, or with one line saying why there are none (being read, could not be read, no such name).
  const open = menu !== null;
  const hasItems = items.length > 0;
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0));

  React.useEffect(() => { setActive(0); }, [menu?.kind, menu?.query]);
  // The chosen row stays in sight when the list is longer than the menu.
  React.useEffect(() => { if (open && hasItems) document.getElementById(`${listId}-option-${activeIndex}`)?.scrollIntoView({ block: "nearest" }); }, [open, hasItems, activeIndex, listId]);
  React.useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [value]);

  function pick(entry: MenuItem) {
    if (!menu) return;
    if (entry.type === "command") {
      if (entry.item.unavailable) return;
      onChange(value.slice(menu.query.length + 1).replace(/^\s+/, ""));
      onPickCommand?.(entry.item);
    } else {
      const end = caret ?? value.length;
      const next = `${value.slice(0, menu.start)}@${entry.item.name} ${value.slice(end)}`;
      onChange(next);
      onPickAgent?.(entry.item);
      const position = menu.start + entry.item.name.length + 2;
      // Only while nothing has been typed since: a late frame must not pull the caret back into the middle of what the person is writing.
      requestAnimationFrame(() => { if (textarea.current && textarea.current.value === next) { textarea.current.setSelectionRange(position, position); setCaret(position); } });
    }
    textarea.current?.focus();
  }

  function send() {
    if (!value.trim() || disabled || busy) return;
    onSend(value);
  }

  function queue() {
    if (!value.trim() || disabled || busy || !onQueue) return;
    onQueue(value);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Confirming an IME candidate is not sending; Safari reports it as keyCode 229 rather than isComposing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (open && hasItems) {
      if (event.key === "ArrowDown") { event.preventDefault(); setActive((activeIndex + 1) % items.length); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); setActive((activeIndex - 1 + items.length) % items.length); return; }
      if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); const entry = items[activeIndex]; if (entry) pick(entry); return; }
    }
    // Escape closes the menu whether or not it has items to pick.
    if (open && event.key === "Escape") { event.preventDefault(); setDismissed(value); return; }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (onQueue) queue(); else if (value.trim()) onQueueUnavailable?.();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); return; }
    // Escape in the text field never reaches the agent's round: stopping is the 停止这一轮 control's alone.
  }

  const skills = items.filter(entry => entry.type === "command" && entry.item.kind === "skill");
  const commandItems = items.filter(entry => entry.type === "command" && entry.item.kind === "command");
  const businessAgents = items.filter(entry => entry.type === "agent" && !entry.item.system);
  const systemAgents = items.filter(entry => entry.type === "agent" && entry.item.system);
  const optionId = (index: number) => `${listId}-option-${index}`;
  const showStop = running && !value.trim() && onStop && !actions;

  function renderGroup(title: string | null, group: MenuItem[]) {
    if (group.length === 0) return null;
    return (
      <>
        {title && <li role="presentation" className="px-2.5 pb-1 pt-2 text-caption text-muted-foreground">{title}</li>}
        {group.map(entry => {
          const index = items.indexOf(entry);
          const selected = index === activeIndex;
          return (
            <li
              key={`${entry.type}-${entry.item.id}`}
              id={optionId(index)}
              role="option"
              aria-selected={selected}
              aria-disabled={entry.type === "command" && entry.item.unavailable ? true : undefined}
              onMouseDown={event => { event.preventDefault(); pick(entry); }}
              onMouseEnter={() => setActive(index)}
              className={cn("flex items-center gap-2.5 rounded-md px-2.5 py-2", entry.type === "command" && entry.item.unavailable ? "cursor-not-allowed opacity-70" : "cursor-pointer", selected && "bg-accent font-semibold text-foreground")}
            >
              {entry.type === "command" ? (
                <>
                  <span aria-hidden="true" className={cn("flex size-7 shrink-0 items-center justify-center rounded-sm", entry.item.kind === "skill" && selected ? "bg-accent text-primary" : "bg-muted text-text-secondary")}>
                    {entry.item.kind === "skill" ? <Sparkles className="size-3.5" strokeWidth={1.7} /> : <Slash className="size-3.5" strokeWidth={1.7} />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium text-foreground">{entry.item.name}</span>
                    {entry.item.unavailable
                      ? <span className="text-caption text-muted-foreground">现在不能用：{entry.item.unavailable}</span>
                      : entry.item.description && <span className="truncate text-caption text-muted-foreground">{entry.item.description}</span>}
                  </span>
                  <span className="shrink-0 font-mono text-caption text-muted-foreground">{entry.item.slug}</span>
                </>
              ) : (
                <>
                  {entry.item.avatar}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium text-foreground">{entry.item.name}</span>
                    <span className="truncate text-caption text-muted-foreground">{entry.item.state}</span>
                  </span>
                  {!entry.item.system && <span className={cn("shrink-0 text-caption", entry.item.delivery === "now" ? "text-primary" : "text-muted-foreground")}>{entry.item.delivery === "now" ? "立即送达" : "排队"}</span>}
                </>
              )}
            </li>
          );
        })}
      </>
    );
  }

  return (
    <div className={cn("group/composer-box relative flex flex-col gap-2", className)}>
      {open && (
        <div className="absolute inset-x-0 bottom-full z-20 mb-2 rounded-lg bg-raised p-1.5 text-small shadow-md">
          <ul id={listId} role="listbox" aria-label={menu?.kind === "command" ? "技能与命令" : "选择智能体"} className="m-0 flex max-h-80 list-none flex-col overflow-y-auto p-0">
            {menu?.kind === "command" ? (
              <>
                {commandStatus && <li role="presentation" className="px-2.5 py-1.5 text-caption text-muted-foreground">{commandStatus}</li>}
                {!hasItems && <li role="presentation" className="px-2.5 py-1.5 text-caption text-muted-foreground">没有匹配的技能或命令；按 Esc 关闭，或继续输入。</li>}
                {renderGroup(skillScope ? `技能 · ${skillScope}` : "技能", skills)}
                {skills.length > 0 && commandItems.length > 0 && <li role="presentation" className="mx-2.5 my-1 h-px bg-border" />}
                {renderGroup("命令", commandItems)}
              </>
            ) : (
              <>
                {!hasItems && <li role="presentation" data-mention-status="" className="px-2.5 py-1.5 text-caption text-muted-foreground">{agentStatus ?? (agents.length ? "没有叫这个名字的智能体；按 Esc 关闭，或继续输入。" : "这个团队里没有别的智能体可以转给。")}</li>}
                {renderGroup("转给智能体", businessAgents)}
                {businessAgents.length > 0 && systemAgents.length > 0 && <li role="presentation" className="mx-2.5 my-1 h-px bg-border" />}
                {renderGroup(null, systemAgents)}
              </>
            )}
          </ul>
          <p className="m-0 px-2.5 pb-1 pt-1.5 text-caption text-muted-foreground">{hasItems ? "↑↓ 选择 · 回车确认 · Esc 关闭" : "Esc 关闭"}{menu?.kind === "mention" ? " · 可以 @ 多个" : ""}</p>
        </div>
      )}

      {notice && (
        <p role="status" data-composer-notice="" className="m-0 flex items-start gap-2 text-caption text-text-secondary">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.7} />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{notice.text}</span>
          <button type="button" aria-label="关闭提示" onClick={notice.onDismiss} className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground outline-none hover:bg-field hover:text-foreground focus-visible:shadow-[var(--focus-ring)]">
            <Icon name="x" size={12} />
          </button>
        </p>
      )}
      <div data-file-drag={fileDrag === "accept" ? "accept" : fileDrag ? "blocked" : undefined} className={cn("flex flex-col gap-1.5 rounded-xl border border-line-strong bg-raised pb-2 pl-4 pr-2.5 pt-3 [@media(max-height:859px)]:pt-2 has-[textarea:focus-visible]:outline-solid has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:-outline-offset-2 has-[textarea:focus-visible]:outline-primary", open && "shadow-[var(--focus-ring),var(--shadow-panel)]", disabled && "opacity-60", fileDrag === "accept" ? "border-dashed border-primary bg-accent/30" : fileDrag && "cursor-not-allowed border-dashed border-destructive")}>
        {fileDrag === "accept" ? <p role="status" data-file-drag-label="" className="m-0 text-label text-primary">松手就加上，和这条消息一起发</p>
          : fileDrag && <p role="status" data-file-drag-label="" className="m-0 text-caption text-destructive">不能放在这里：现在还不能附图片或文件。</p>}
        {inside && <div data-composer-inside="" className="-ml-2 mb-0.5 flex min-w-0 flex-col gap-1.5">{inside}</div>}
        {/* The label and the chips share one line, so the label costs no height where there are chips. On a short window the tools
            move up to this line too. The textarea can share the send row when there is room for it. */}
        {(heading || attachments.length > 0 || tools || status) && (
          // Alone on its line (no chips, no tools), the label gives its height back to the conversation on a short window.
          <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1.5 empty:hidden", attachments.length === 0 && !tools && !status && "[@media(max-height:859px)]:hidden")}>
            {heading && <label htmlFor={boxId} data-composer-heading="" className="w-fit text-caption text-muted-foreground">{heading}</label>}
            {status && <span data-composer-status="" className="inline-flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">{status}</span>}
            {tools && <span data-composer-tools-short="" className="hidden items-center gap-0.5 [@media(max-height:859px)]:flex">{tools}</span>}
            {attachments.map(attachment => (
              <span key={attachment.id} data-attachment-kind={attachment.kind} className="inline-flex items-center gap-1.5 rounded-md bg-muted py-0.5 pl-2.5 pr-1.5 text-caption text-text-secondary">
                {attachment.kind === "task" ? <Icon name="work" size={12} filled={false} /> : attachment.kind === "document" || attachment.kind === "paste" ? <Icon name="document" size={12} /> : <Sparkles aria-hidden="true" className="size-3 text-primary" strokeWidth={1.7} />}
                {attachment.kind === "paste" && onOpenAttachment
                  ? <button type="button" onClick={() => onOpenAttachment(attachment.id)} className="cursor-pointer border-0 bg-transparent p-0 text-caption text-text-secondary underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:shadow-[var(--focus-ring)]">{attachment.label}</button>
                  : attachment.label}
                {onRemoveAttachment && (
                  <button type="button" aria-label={`移除 ${attachment.label}`} onClick={() => onRemoveAttachment(attachment.id)} className="inline-flex size-4 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-field hover:text-foreground">
                    <Icon name="x" size={12} />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        <div className={cn("flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1.5",
          ownRow ? undefined : keepInputRow ? "compact:[@media(max-height:859px)]:flex-nowrap" : "[@media(max-height:859px)]:flex-nowrap")}>
        <textarea
          ref={textarea}
          id={boxId}
          rows={1}
          style={{ "--composer-rows": rows } as React.CSSProperties}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={label}
          aria-describedby={descriptionId}
          maxLength={maxLength}
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && hasItems ? optionId(activeIndex) : undefined}
          onChange={event => { onChange(event.target.value, (event.nativeEvent as InputEvent).inputType); setCaret(event.target.selectionStart); setDismissed(null); }}
          onSelect={event => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={event => {
            const files = [...event.clipboardData.files];
            if (files.length) onPasteFiles?.(files);
            const text = event.clipboardData.getData("text/plain");
            if (text && onPasteText?.(text, { start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })) event.preventDefault();
          }}
          onBlur={() => setDismissed(value)}
          onFocus={() => setDismissed(null)}
          className={cn("max-h-40 min-h-[34px] min-w-0 flex-[1_1_100%] resize-none border-0 bg-transparent px-0 py-1 text-body leading-(--leading-body) text-foreground outline-none placeholder:text-muted-foreground [@media(min-height:860px)]:min-h-[calc(var(--composer-rows)*1lh)] [@media(min-height:860px)]:py-0",
            ownRow ? undefined : keepInputRow ? "compact:[@media(max-height:859px)]:flex-[1_1_0%]" : "[@media(max-height:859px)]:flex-[1_1_0%]")}
        />
        {/* The tool row: what can go with the message on the left, the round send (or stop) button at the right end. */}
        <div data-composer-tools="" className={cn("flex min-w-0 flex-[1_1_100%] items-center gap-0.5",
          ownRow ? "justify-end" : keepInputRow ? "compact:[@media(max-height:859px)]:flex-none max-compact:justify-end" : "[@media(max-height:859px)]:flex-none")}>
          {onAttach && (
            <button type="button" aria-label="添加任务、文档或文件" onClick={onAttach} disabled={disabled} className="-ml-2 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-text-secondary outline-none hover:bg-field hover:text-foreground focus-visible:shadow-[var(--focus-ring)]">
              <Icon name="plus" size={20} />
            </button>
          )}
          {lead && <span data-composer-lead="" className="-ml-1.5 mr-1.5 flex shrink-0 items-center">{lead}</span>}
          {tools && <span className="-ml-1.5 flex items-center gap-0.5 [@media(max-height:859px)]:hidden">{tools}</span>}
          <span className="min-w-0 flex-1 [@media(max-height:859px)]:hidden" />
          {showStop && <button type="button" aria-label="停止这一轮" title="停止这一轮" onClick={onStop} className="inline-flex size-10 shrink-0 [@media(max-height:859px)]:size-9 cursor-pointer items-center justify-center rounded-full border-0 bg-brand text-on-brand outline-none hover:bg-brand-hover active:bg-brand-pressed focus-visible:shadow-[var(--focus-ring)]">
              <Square aria-hidden="true" className="size-3.5 fill-current" strokeWidth={0} />
            </button>}
          {actions ? <div data-composer-actions="" className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5">{actions}</div> : splitSend && onQueue ? (
            <div role="group" aria-label="发送方式" className="flex shrink-0 items-center gap-1.5">
              {/* The drawing draws only the round send key (an idle agent); these two, while a turn runs and can take an addition, are the page's
                  shared text buttons: the default way primary, the other secondary (38px, 14px at 600). */}
              <Button type="button" variant="primary" data-send-way={splitSend.sendWay ?? "insert"} onClick={send} disabled={!value.trim() || disabled || busy}>{splitSend.sendLabel}</Button>
              <Button type="button" variant="secondary" data-send-way={splitSend.queueWay ?? "queue"} onClick={queue} disabled={!value.trim() || disabled || busy}>{splitSend.queueLabel}</Button>
            </div>
          ) : !showStop && (
            <button type="button" aria-label={sendLabels[mode]} title={sendLabels[mode]} onClick={send} disabled={!value.trim() || disabled || busy} className="inline-flex size-10 shrink-0 [@media(max-height:859px)]:size-9 cursor-pointer items-center justify-center rounded-full border-0 bg-brand text-on-brand outline-none hover:bg-brand-hover active:bg-brand-pressed focus-visible:shadow-[var(--focus-ring)] disabled:cursor-default disabled:opacity-50">
              <Icon name="arrow-up" size={20} strokeWidth={2.2} />
            </button>
          )}
        </div>
        </div>
      </div>
      {meta && <div data-composer-meta="" className="flex flex-wrap justify-center gap-x-3.5 gap-y-1 text-caption text-muted-foreground">{meta}</div>}
      {hints && <div data-composer-hints="" className="max-compact:sr-only flex flex-wrap justify-center gap-x-3.5 gap-y-1 text-caption text-muted-foreground compact:absolute compact:inset-x-0 compact:top-full compact:flex-nowrap compact:overflow-hidden compact:pt-1 compact:opacity-0 compact:group-focus-within/composer-box:opacity-100">{hints}</div>}
    </div>
  );
}

/**
 * What a page may ask the main process, and what it gets back. This is the whole surface: the page has no Node, no token and no
 * network of its own. How to use it from a page: docs/architecture/desktop-data-layer.md; the React hooks are in renderer/data/.
 *
 * Every call and subscription names its `spaceId`, so words typed for one project can never reach another after a switch.
 */
import { terminalOpenRequest, type Terminal, type TerminalList } from "@evoloop/contracts/terminal";
import type { TerminalPush, TerminalRunning } from "./terminal";
import { previewAt, previewPath, previewRect, type PickedElement, type PreviewOutside, type PreviewState, type PreviewStill } from "./preview";
import { webdocZoom, type WebdocState } from "./webdoc";
import { z } from "zod";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import { MEDIA_LIMITS, type ImageType } from "@evoloop/contracts/session-media";
import type { Attached, Hanging } from "./attach";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { WorkspaceEntry, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import { resourceRef, type ResourceName, type ResourceTypes } from "./resources";
import { sceneRestoreRequest, sceneUndoRequest, type SceneRestored, type SceneUndone } from "@evoloop/contracts/scene";
import { ownSessionPullRequestFixRequest } from "@evoloop/contracts/own-session-fix";
import { ownSessionCreateRequest, ownSessionEndRequest, ownSessionModelRequest, type OwnSession, type OwnSessionBranch, type OwnSessionCheckLog, type OwnSessionEnding, type OwnSessionModelReply } from "@evoloop/contracts/own-sessions";
import { ownSessionReviewRequest, ownSessionReviewFixRequest, ownSessionReviewSkipRequest, type OwnSessionReviews, type OwnSessionReview, type OwnSessionReviewSteps, type OwnSessionReviewStepWhole } from "@evoloop/contracts/own-session-review";
import { sceneRead, type ScenePush, type SceneReads } from "./scene";
import { copiedPictureLimit } from "./picture";
import type { DocFound } from "./docs";

// ---- What went wrong, always in this shape -------------------------------------------------------------------------------------

/** What the dialog before ending shows. The last three are newer than some services, which say nothing of them. */
export type Ending = OwnSessionEnding & { unbranched?: number; unsent?: Array<{ messageId: string; text: string }>; ignored?: { names: string[]; more: number; partial?: string[] };
  unread?: Array<"checks" | "services" | "terminals">; repositories?: string[]; moreRepositories?: number; submoduleCommits?: string[] };

export interface Failure {
  /** The service's own code when it answered with one; otherwise one of `localCodes`. */
  code: string;
  /** One sentence a person can read. */
  message: string;
}
export const localCodes = ["OFFLINE", "UNREACHABLE", "ADDRESS_INVALID", "ADDRESS_INSECURE", "NOT_EVOLOOP", "NO_PROJECT", "KEYCHAIN_UNAVAILABLE",
  "INVALID_REQUEST", "SPACE_GONE", "NOT_IMPLEMENTED"] as const;
export type LocalCode = (typeof localCodes)[number];
export type Reply<T> = { ok: true; value: T } | { ok: false; error: Failure };

// ---- Topics: subscribe, get the present value at once, then every change ---------------------------------------------------------

/** One project on one service as one identity. Everything stored on this computer is kept apart per space. */
export interface Space {
  id: string;
  origin: string;
  projectId: string;
  projectTitle: string;
  actorId: string;
}
export interface AppView {
  spaces: Space[];
  /** Null: nobody is signed in, show the sign-in page. */
  currentId: string | null;
  /** How many things wait for this person, by space ID, the projects that are not open included. No entry: not read whole, or not now (shared/waiting.ts). */
  waiting: Record<string, number>;
  /** Why the last sign-in ended by itself (the token was refused, the project was taken away). Null after a normal sign-out. */
  notice: (Failure & { origin: string }) | null;
  /** This computer cannot keep what comes in, or a damaged copy was made anew: said wherever the person is. The chats go on. Null: all is kept. */
  storage: Failure | null;
  /** Words or an operation on this computer that cannot be read. `STORAGE_UNREAD`: said until `storage.acknowledge`; `STORAGE_UNWRITTEN`: until it is written. */
  unreadable?: Failure;
  /** Spaces whose copy on this computer could not be opened: said instead of their pages, which would wait for ever. */
  unopened?: string[];
}

/** The connection of one space. */
export type LinkView =
  /**
   * Making contact: the application was just opened, or the computer woke up. Saved content is already on screen. `keychain`: before any of that,
   * the system keychain has not answered for two seconds; it may be waiting for the person in a dialog of its own.
   */
  | { state: "connecting"; keychain?: true }
  /** `chat` false: this identity gets no streamed text; conversations are read, not streamed. */
  | { state: "online"; chat: boolean }
  /**
   * It keeps trying by itself. `since`: when this client noticed. `heardAt`: the last time anything came from the service, also in an earlier
   * run, so what is on screen is from then; null when never.
   */
  | { state: "offline"; since: string; heardAt: string | null; error: Failure }
  /** It will not try again by itself: the client is too old, the address goes through the Hub, the service has no event stream. */
  | { state: "stopped"; error: Failure };

/**
 * How far to trust what is on screen.
 *  current   the same as the service, as far as its events tell
 *  checking  being compared or read again now; keep it on screen
 *  saved     no connection: what was read at `readAt`
 *  failed    the last read failed (`error`); `data` is what was read before
 */
export type Freshness = "current" | "checking" | "saved" | "failed";
export interface Snapshot<T> {
  /** Null: never read on this computer. With `checking` that is a first load; with `saved` there is nothing to show offline. */
  data: T | null;
  /** When `data` was read from the service. */
  readAt: string | null;
  freshness: Freshness;
  error: Failure | null;
}

/** Whom a chat is with. Take it from `TeamMember.chat`; do not build one. */
export const chatTarget = z.union([
  z.strictObject({ seatId: z.uuid() }),
  z.strictObject({ sessionKey: z.string().regex(/^(?:owned|external):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i) }),
]);
export type ChatTarget = z.infer<typeof chatTarget>;
/** The draft key of a chat; `chat.send` with `fromBox` clears the same one. */
export const chatDraftKey = (target: ChatTarget): string => "seatId" in target ? `chat:seat:${target.seatId}` : `chat:${target.sessionKey}`;

/** `signedOut` false: nothing was done yet. `with`: whom unsent words are to. `others`: further projects of the same sign-in. */
export interface SignOut { signedOut: boolean; unsent: number; unreadable: boolean; with?: string[]; others?: string[] }

/** A Turn as this client keeps it. `cutAt`: what it was still writing when the person stopped it: not applied, so not among its steps. */
export type ChatTurn = WorkspaceTurn & { cutAt?: WorkspaceTool };

/** One main Session's stretch of the chat. A chat with one Session has one; a seat has one per tenure that has been read. */
export interface ChatSegment {
  /** A stretch of a seat's chat whose Session cannot be read: the older ones follow all the same. */
  unreadable?: boolean;
  sessionKey: SessionKey;
  /** Set where the seat changed its main Session: draw one line above this segment. */
  handover: { at: string; by: string; reason: string } | null;
  /** Oldest first, already merged with what is being written now: the body of a running entry grows by itself. */
  entries: WorkspaceEntry[];
  /** For folding work into cards: `entry.turnId` points here, and the Task is in `turn.origin`. */
  turns: WorkspaceTurn[];
}
/** The person's own words that are not in the timeline yet. They leave this list when their entry appears. */
export interface OutgoingMessage {
  /** Kept at the seat, and said by this person: `chat.withdraw` takes it back. */
  held?: true;
  /** In a Session's queue, not read yet: `error` says why, and `session.message.cancel` takes it back. */
  queued?: true;
  /** Somebody else said it: it is shown as theirs, and nothing is offered on it. */
  other?: true;
  /** The pictures and files that go with the words, in the order the engine has them. */
  attachments?: Attached[];
  operationId: string;
  messageId: string;
  content: string;
  createdAt: string;
  /**
   * sending      on its way
   * unconfirmed  the answer was lost; it is being looked up by its operation ID. `chat.retry` sends the same operation again, never twice.
   *              With `error.code` DELIVERY_UNCONFIRMED the service has the words but cannot say whether the agent got them, and will not repeat them:
   *              `chat.retry` then says them again as a new message (the agent may hear them twice), `chat.edit` takes them back into the draft
   * refused      the service said no (`error`); nothing was saved there. Offer to edit and send again
   * waiting      the service has it, the agent has not read it yet (`error` says why, when known)
   */
  state: "sending" | "unconfirmed" | "refused" | "waiting";
  error: Failure | null;
}
export interface ChatView {
  title: string;
  /** Oldest first. */
  segments: ChatSegment[];
  /** Whether there is more above. `chat.older` reads it. `paused`: much was read with nothing to show, and it goes on when asked. */
  older: "more" | "loading" | "failed" | "paused" | "end";
  outgoing: OutgoingMessage[];
  /** What the agent is doing; null when not known. */
  session: ProjectSessionState | null;
  /**
   * Of a seat's chat: the Session a picture or file goes up to (null: the seat has none) and whether its engine takes pictures (null: not known
   * yet). Absent from a Session's own chat, which takes neither.
   */
  uploadsTo?: { sessionId: string | null; takesImages: boolean | null };
}
/** The first message is always a snapshot. `renderer/data` applies the patches: a page only ever sees the whole view. */
export type ChatPush =
  | { kind: "snapshot"; snapshot: Snapshot<ChatView> }
  /** At most one message per animation frame, however fast the text comes; one a second while the window is hidden. */
  | { kind: "patches"; patches: ChatPatch[] };
export type ChatPatch =
  /** Text to append to one entry. */
  | { op: "text"; sessionKey: SessionKey; entryId: string; text: string }
  /** Replaces the entry with this ID. A new one goes before `before`, or at the end. */
  | { op: "entry"; sessionKey: SessionKey; entry: WorkspaceEntry; before: string | null }
  /** Older ones, above everything there is. */
  | { op: "older"; sessionKey: SessionKey; entries: WorkspaceEntry[] }
  | { op: "turn"; sessionKey: SessionKey; turn: WorkspaceTurn }
  | { op: "view"; set: Partial<Omit<ChatView, "segments">> }
  | { op: "snapshot"; set: Omit<Snapshot<never>, "data"> };

/**
 * An operation other than a chat message whose result is not known yet, or that turned out to be refused after its answer was lost (`refused`, `error`
 * says why): the client says so below every page until the person has seen it (`operation.dismiss`).
 */
export interface PendingOperation { operationId: string; type: string; createdAt: string; state: "sending" | "unconfirmed" | "refused"; error: Failure | null }
/** `pending`: on its way or not yet known; `unconfirmed`: it went, and no confirmation has come. `unknown`: the service never heard of it. */
/** `again`: words whose answer was lost, that `chat.retry` sends as the same operation: never twice. */
export type OperationStanding = { state: "pending"; unconfirmed?: true; again?: true } | { state: "applied" | "unknown" } | { state: "refused"; error: Failure };

const spaceId = z.string().regex(/^[0-9a-f]{32}$/);
export const topicSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("app") }),
  z.strictObject({ kind: z.literal("link"), spaceId }),
  z.strictObject({ kind: z.literal("resource"), spaceId, ref: resourceRef }),
  z.strictObject({ kind: z.literal("chat"), spaceId, target: chatTarget }),
  z.strictObject({ kind: z.literal("operations"), spaceId }),
  /** What to read again of one session's scene. */
  z.strictObject({ kind: z.literal("scene"), spaceId, sessionId: z.uuid() }),
  /** Where one session's preview stands: its address, its title, whether it is loading. */
  z.strictObject({ kind: z.literal("preview"), spaceId, sessionId: z.uuid() }),
  /** How one web-format Document's view stands: read or not, and which of its pictures are missing. */
  z.strictObject({ kind: z.literal("webdoc"), spaceId, documentId: z.uuid(), revisionId: z.uuid() }),
  /** One terminal's output. Watching attaches to it; leaving detaches and ends nothing. */
  z.strictObject({ kind: z.literal("terminal"), spaceId, sessionId: z.uuid(), id: z.uuid() }),
]);
export type Topic = z.infer<typeof topicSchema>;
export type TopicMessage<T extends Topic> =
  T extends { kind: "app" } ? AppView
  : T extends { kind: "link" } ? LinkView
  : T extends { kind: "resource"; ref: { name: infer N extends ResourceName } } ? Snapshot<ResourceTypes[N]>
  : T extends { kind: "chat" } ? ChatPush
  : T extends { kind: "operations" } ? PendingOperation[]
  : T extends { kind: "scene" } ? ScenePush
  : T extends { kind: "preview" } ? PreviewState
  : T extends { kind: "webdoc" } ? WebdocState
  : T extends { kind: "terminal" } ? TerminalPush
  : never;

// ---- Requests: one answer each -------------------------------------------------------------------------------------------------

/** The commands a page may send. The main process adds `projectId` and `operationId` and checks the whole against the service's own schema. */
export const pageCommandTypes = ["decision.request.answer", "session.input.reply", "session.message.cancel", "runtime.session.recovery.resume",
  // Accepting a Delivery or sending it back, and what came of really using it. Never sent again by itself: `unconfirmed` is looked up like the others.
  "observation.record", "task.liveUse.record",
  // Answering a personal hand-off, and closing what was accepted.
  "task.handoff.respond", "task.close"] as const;
export type PageCommandType = (typeof pageCommandTypes)[number];

export type CommandOutcome =
  | { status: "applied"; operationId: string; entityId: string }
  /** The service refused; nothing changed. `currentVersion` when somebody else changed it first: read it again. */
  | { status: "rejected"; operationId: string; error: Failure; currentVersion: number | null }
  /** Not known. It stays in the `operations` topic and is looked up by its ID until it is. */
  | { status: "unconfirmed"; operationId: string };

const text = z.string().trim().min(1).max(16000);
const measure = z.number().int().nonnegative().nullable();
const attached = z.strictObject({ mediaId: z.uuid(), sessionId: z.uuid(), kind: z.enum(["image", "file"]), name: z.string().max(200), byteSize: measure, width: measure, height: measure });
const draftKey = z.string().min(1).max(200);
export const requestSchemas = {
  /** The token goes in here once and never comes back out. On success the new space is already the current one. */
  "account.login": z.strictObject({ address: z.string().trim().min(1).max(2048), token: z.string().trim().min(1).max(4096) }),
  /**
   * Deletes the token and everything stored for this identity on this computer, in all its projects, the person's unsent words included. When there
   * are such words, or some of which nobody knows whether they arrived, it does nothing and says how many
   * (`unreadable`: and that there may be more, in a file that cannot be read now); ask the person once, then come again with `discardUnsent`.
   */
  "account.logout": z.strictObject({ spaceId, discardUnsent: z.boolean().default(false) }),
  "account.dismissNotice": z.strictObject({}),
  "storage.acknowledge": z.strictObject({}),
  "space.select": z.strictObject({ spaceId }),
  /** "Try again now", without waiting for the next attempt. */
  "link.retry": z.strictObject({ spaceId }),
  /** Only from main.tsx: Chromium tells the page, not the main process, that the network is there again. */
  "network.back": z.strictObject({}),
  "resource.refresh": z.strictObject({ spaceId, ref: resourceRef }),
  "chat.older": z.strictObject({ spaceId, target: chatTarget }),
  /** The person is not at the end of this chat (`away`), or is back at it: while away, nothing of it leaves the memory. */
  "chat.away": z.strictObject({ spaceId, target: chatTarget, away: z.boolean() }),
  /** Takes back words the seat still keeps. */
  "chat.withdraw": z.strictObject({ spaceId, seatId: z.uuid(), messageId: z.uuid() }),
  /**
   * One entry whole: an answer the list has cut (`truncated`), or a step with its input and output (`detail`). Asked of the service each time. The
   * whole text of an answer also takes its place in the chat; what a step read and wrote is only in this answer and is not kept on this computer.
   */
  "chat.entry": z.strictObject({ spaceId, sessionKey: z.string().min(1).max(300), turnId: z.string().min(1).max(256), nativeItemId: z.string().min(1).max(256) }),
  /**
   * The bytes of one picture of the chat (`entry.media`, kind "image"). Only PNG, JPEG, GIF and WebP up to the service's own limit; anything else fails.
   * Asked of the service each time and never stored on this computer: keep it while it is shown.
   */
  "chat.media": z.strictObject({ spaceId, sessionKey: z.string().min(1).max(300), mediaId: z.uuid(), variant: z.enum(["thumb", "original"]) }),
  /**
   * The pictures attached to the documents a Task's current revision fixes, each checked against the hash that revision lists. Kept in this
   * identity's copy, so they are here offline once read.
   */
  "task.pictures": z.strictObject({ spaceId, taskId: z.uuid() }),
  /** The words of one fixed revision of a Document: what was handed in, as it was then. One page from the start; `whole` false says there is more. Not kept on this computer. */
  "document.words": z.strictObject({ spaceId, documentId: z.uuid(), revisionId: z.uuid() }),
  /** The whole of an evoLoop skill, at the version `roleSkills` names. */
  "skill.words": z.strictObject({ spaceId, roleId: z.uuid(), name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), commit: z.string().regex(/^[a-f0-9]{40}$/), hash: z.string().regex(/^[a-f0-9]{64}$/) }),
  /** 文档: a title search over every document, or (`kind`) every report; `cursor` as the last answer gave it (main/docs.ts). */
  "documents.find": z.strictObject({ spaceId, search: z.string().trim().min(1).max(200).optional(), kind: z.literal("report").optional(), cursor: z.string().min(1).max(512).optional() }),
  /** The pictures attached to that revision, as `task.pictures` gives a Task's. */
  "document.pictures": z.strictObject({ spaceId, documentId: z.uuid(), revisionId: z.uuid() }),
  /**
   * One picture or file goes up to the Session that holds the seat now, after the ones this seat was given before it. The page keeps the bytes
   * until the words are sent: a change of main Session needs them again.
   */
  "chat.attach": z.strictObject({ spaceId, seatId: z.uuid(), name: z.string().min(1).max(1000), mediaType: z.string().max(100).optional(),
    bytes: z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= MEDIA_LIMITS.fileBytes) }),
  /** One picture or file for the first words of a session that is not there yet. It is in no Session: `sessionId` comes back empty. */
  "own.attach": z.strictObject({ spaceId, name: z.string().min(1).max(1000), mediaType: z.string().max(100).optional(),
    bytes: z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= MEDIA_LIMITS.fileBytes) }),
  /**
   * The Session that holds the seat now, asked of the service each time: words that waited for something to go up are said to the one there is
   * then, not the one there was when send was pressed.
   */
  "chat.uploadsTo": z.strictObject({ spaceId, seatId: z.uuid() }),
  /** Answers as soon as the words are written down here (with `wait`, once the service has); what becomes of them is in `ChatView.outgoing`. Offline: `OFFLINE`, nothing is sent or queued, the draft stays. */
  "chat.send": z.strictObject({ spaceId, target: chatTarget, content: text, whenBusy: z.enum(["interject", "queue"]).default("interject"),
    /** What went up with `chat.attach` and goes with these words. Only to a seat. */
    attachments: z.array(attached).max(MEDIA_LIMITS.attachmentsPerInput).optional(),
    /** The words are the ones in the chat's box: its draft goes. Words sent by a button leave the draft alone. */
    fromBox: z.boolean().default(false),
    /**
     * Given by a page that writes down what it is about to say before it says it: asked again with the same one, nothing is said twice, and
     * `operation.look` says what became of it.
     */
    operationId: z.uuid().optional(),
    /** For words sent from a place that does not show the chat: the answer says whether they were taken. */
    wait: z.boolean().default(false) }),
  "chat.retry": z.strictObject({ spaceId, operationId: z.uuid() }),
  /** Takes a refused message, or one with DELIVERY_UNCONFIRMED, off the list and gives its text back as the draft. */
  /** `into`: the chat whose box takes the words, when that is not the one they were sent to. */
  "chat.edit": z.strictObject({ spaceId, operationId: z.uuid(), into: chatTarget.optional() }),
  /** The person has seen that an operation was refused: it leaves the `operations` topic. */
  "operation.dismiss": z.strictObject({ spaceId, operationId: z.uuid() }),
  /** A page may give the command's `operationId` itself, to write it down before it sends it. */
  "command.run": z.strictObject({ spaceId, command: z.looseObject({ type: z.enum(pageCommandTypes), operationId: z.uuid().optional() }) }),
  /**
   * Stops what the Session is doing now (`session.message.interrupt`; `runId`: the Task's run). Pressed before the Turn has begun, it is stopped as soon
   * as it has. `turnId`: the Turn asked to stop, null when none could be told (a run, which `runId` then names, or nothing was being answered).
   * `current`: from a page that does not have the conversation: whatever the Session is at now, and nothing that has not begun. `since` is when what
   * the person saw of it was so already: what began later is something else, and is not stopped.
   */
  "turn.stop": z.strictObject({ spaceId, sessionId: z.uuid(), runId: z.uuid().optional(), /** The Turn the page saw running; none when the words just sent have no Turn yet. */ turnId: z.string().max(200).optional(), current: z.strictObject({ since: z.iso.datetime() }).optional() }),
  /** A reading of a session's working directory (shared/scene.ts). Not kept on this computer. */
  "scene.read": z.strictObject({ spaceId, sessionId: z.uuid(), read: sceneRead }),
  /** Takes back the last Turn's changes, and brings them back again. `operationId`: the same one again does it once. */
  // `exclude`: files that would go back and are to stay (a service from before it refuses the field, and the page then offers no choice).
  "scene.undo": sceneUndoRequest.extend({ spaceId, sessionId: z.uuid(), exclude: z.array(z.string().min(1).max(4096)).max(5000).optional() }),
  "scene.restore": sceneRestoreRequest.extend({ spaceId, sessionId: z.uuid(), undoId: z.uuid() }),
  /** Asks the agent of one's own session to commit and open a pull request. `id` is the session's own id, not its Session's. */
  /** The preview (shared/preview.ts). `rect` is where its frame stands in the page; `width` null: as wide as that. */
  "preview.show": z.strictObject({ spaceId, sessionId: z.uuid(), port: previewAt, rect: previewRect, width: z.number().int().min(200).max(2000).nullable() }),
  "preview.hide": z.strictObject({ spaceId, sessionId: z.uuid() }),
  "preview.go": z.strictObject({ spaceId, sessionId: z.uuid(), port: previewAt, path: previewPath, /** The client asks by itself. */ keep: z.boolean().optional() }),
  /** Whether it answers with a web page: asked before the preview opens by itself. */
  "preview.probe": z.strictObject({ spaceId, sessionId: z.uuid(), port: previewAt, path: previewPath }),
  "preview.back": z.strictObject({ spaceId, sessionId: z.uuid() }),
  "preview.reload": z.strictObject({ spaceId, sessionId: z.uuid(), /** The client asks by itself. */ itself: z.boolean().optional() }),
  /** A picture of it. The page shows the picture and then hides the view; `preview.show` brings it back. */
  "preview.still": z.strictObject({ spaceId, sessionId: z.uuid() }),
  "preview.at": z.strictObject({ spaceId, sessionId: z.uuid(), x: z.number().min(0).max(20_000), y: z.number().min(0).max(20_000) }),
  "preview.live": z.strictObject({ spaceId, sessionId: z.uuid() }),
  /** A web-format Document (shared/webdoc.ts), placed like the preview: `still`, then `hide`, lets something of the page lie on top. */
  "webdoc.show": z.strictObject({ spaceId, documentId: z.uuid(), revisionId: z.uuid(), rect: previewRect, zoom: webdocZoom }),
  "webdoc.hide": z.strictObject({ spaceId, documentId: z.uuid(), revisionId: z.uuid() }),
  "webdoc.retry": z.strictObject({ spaceId, documentId: z.uuid(), revisionId: z.uuid() }),
  "webdoc.still": z.strictObject({ spaceId, documentId: z.uuid(), revisionId: z.uuid() }),
  /** Opens the page on show in the person's own browser. No address goes with it. `agreed`: they were asked, and said yes to the page they pressed on. */
  "preview.outside": z.strictObject({ spaceId, sessionId: z.uuid(), agreed: z.boolean() }),
  /** Terminals (contracts/terminal.ts). What is typed and the size go over the connection that watching made. */
  "terminal.list": z.strictObject({ spaceId, sessionId: z.uuid() }),
  "terminal.open": z.strictObject({ spaceId, sessionId: z.uuid(), open: terminalOpenRequest }),
  "terminal.close": z.strictObject({ spaceId, sessionId: z.uuid(), id: z.uuid() }),
  /** What closing would end besides the shell, to be said before it is closed. */
  "terminal.running": z.strictObject({ spaceId, sessionId: z.uuid(), id: z.uuid() }),
  "terminal.input": z.strictObject({ spaceId, sessionId: z.uuid(), id: z.uuid(), data: z.string().max(1_000_000) }),
  "terminal.resize": z.strictObject({ spaceId, sessionId: z.uuid(), id: z.uuid(), cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(1000) }),
  "own.pullRequest": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  /** GitHub is asked now about the pull request's checks and conflicts. */
  "own.checks": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  /** The Session is asked to put right what is wrong with its pull request (contracts/own-session-fix.ts); and that is stopped. */
  "own.fixPullRequest": ownSessionPullRequestFixRequest.extend({ spaceId, id: z.uuid() }),
  "own.stopPullRequestFix": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  /** The last lines of one check's log; `url` is that check's own page. Read each time, kept nowhere. */
  "own.checkLog": z.strictObject({ spaceId, id: z.uuid(), url: z.string().max(500) }),
  /** Another AI looks at what was changed (contracts/own-session-review.ts): how that stands and who can be asked; asked for; these need no change; stopped. */
  "own.review": z.strictObject({ spaceId, id: z.uuid() }),
  /** How one review was gone about: its steps, with `after` only what is new since; one step with what came back; one review of the past, whole. */
  "own.reviewSteps": z.strictObject({ spaceId, id: z.uuid(), reviewId: z.uuid(), after: z.string().max(200).optional() }),
  "own.reviewStep": z.strictObject({ spaceId, id: z.uuid(), reviewId: z.uuid(), n: z.number().int().min(1) }),
  "own.reviewRound": z.strictObject({ spaceId, id: z.uuid(), reviewId: z.uuid() }),
  "own.askReview": ownSessionReviewRequest.extend({ spaceId, id: z.uuid() }),
  "own.skipReview": ownSessionReviewSkipRequest.extend({ spaceId, id: z.uuid() }),
  "own.stopReview": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  "own.fixReview": ownSessionReviewFixRequest.extend({ spaceId, id: z.uuid() }),
  /** The same request again is answered by what it did the first time: keep it until there is an answer. */
  "own.create": z.strictObject({ spaceId, create: ownSessionCreateRequest }),
  /** Another model of the same company, or another step, from the next Turn on. */
  "own.model": ownSessionModelRequest.extend({ spaceId, id: z.uuid() }),
  "own.retry": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  "own.resume": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  "own.branches": z.strictObject({ spaceId, repository: z.string().min(1).max(100), q: z.string().max(250) }),
  /** Stops the helpers it opened that still work, and no Turn of its own. */
  "own.stopHelpers": z.strictObject({ spaceId, id: z.uuid(), operationId: z.uuid() }),
  "own.ending": z.strictObject({ spaceId, id: z.uuid() }),
  "own.find": z.strictObject({ spaceId, id: z.uuid() }),
  /** `expectedTree` and `expectedVersion` are the ones the person was shown: the service refuses when either moved. */
  "own.end": z.strictObject({ spaceId, id: z.uuid(), end: ownSessionEndRequest.extend({ dropUnsent: z.array(z.uuid()).max(500).optional() }) }),
  /** What became of what a page sent, by the operation ID it gave. `chat`: words sent; else a command. */
  "operation.look": z.strictObject({ spaceId, operationId: z.uuid(), kind: z.enum(["chat", "command"]) }),
  "draft.read": z.strictObject({ spaceId, key: draftKey }),
  /** Every draft whose key begins so: for clearing those no page will come back for. */
  "draft.under": z.strictObject({ spaceId, prefix: draftKey }),
  /**
   * Send it with every change: here at once, on disk a moment later, also when the application is quit. An empty text removes the draft. Room
   * for far more than can be sent: no box looks at the answer, and a long paste being cut down has to be there on coming back.
   */
  "draft.write": z.strictObject({ spaceId, key: draftKey, text: z.string().max(4_000_000) }),
  /** Where the person is on a page, for when the application is opened again. The page's own words for it, ids and numbers only: it goes with what came from the service, and signing out does not ask about it. */
  /** `id`: which one, for a page there are many of. */
  "place.read": z.strictObject({ spaceId, page: z.enum(["goals", "session", "new-session", "agent", "composer", "side", "widths", "reviewer"]), id: z.uuid().optional() }),
  /** Room for a new session's request with its longest first words, however they have to be written in JSON. */
  "place.write": z.strictObject({ spaceId, page: z.enum(["goals", "session", "new-session", "agent", "composer", "side", "widths", "reviewer"]), id: z.uuid().optional(), text: z.string().max(120_000) }),
  /** Light, dark, or as the computer is: kept on this computer (main/look.ts). */
  "look.set": z.strictObject({ look: z.enum(["light", "dark", "system"]) }),
  /** Opens an https (or mailto) address in the person's own browser. */
  "external.open": z.strictObject({ url: z.string().max(4096) }),
  /** The picture on show, which the page has drawn to PNG, onto this computer's clipboard. The page itself has no clipboard permission. */
  "picture.copy": z.strictObject({ png: z.instanceof(Uint8Array).refine(bytes => bytes.length <= copiedPictureLimit) }),
  /**
   * A picture the person keeps, written into the downloads folder under its own name (beside a file already there, never over it) and checked by
   * the main process first: at most 20 MB, and a picture by its bytes (main/save-picture.ts). `id` answers `picture.reveal`.
   */
  "picture.save": z.strictObject({ name: z.string().max(1024), bytes: z.instanceof(Uint8Array) }),
  /** Shows in Finder a picture saved since the application was started. No path goes with it. */
  "picture.reveal": z.strictObject({ id: z.uuid() }),
} as const;
export type RequestName = keyof typeof requestSchemas;
export type Look = z.infer<typeof requestSchemas["look.set"]>["look"];
export type RequestInput<N extends RequestName> = z.input<(typeof requestSchemas)[N]>;
export interface TaskPicture {
  /** Where the attachment sits in its document: `current/…`, `target/…` or another. */
  path: string;
  side: "current" | "target" | null;
  /** The Task was registered with it as what it looks like now or should. */
  evidence: boolean;
  mediaType: string;
  /** Null: not shown, and `problem` says why. */
  bytes: Uint8Array | null;
  problem: string | null;
}
/** `unread`: some are neither on this computer nor readable now. `unlisted`: of some document not even the names are known. */
export interface TaskPictures { pictures: TaskPicture[]; unread: boolean; unlisted: boolean; problem: string | null }
export interface RequestValues {
  "account.login": { spaceId: string };
  "account.logout": SignOut;
  "account.dismissNotice": null;
  "storage.acknowledge": null;
  "space.select": null;
  "link.retry": null;
  "network.back": null;
  "resource.refresh": null;
  "chat.older": null;
  "chat.away": null;
  "chat.withdraw": null;
  "chat.attach": Attached;
  "own.attach": Attached;
  "chat.uploadsTo": { sessionId: string | null };
  "chat.entry": WorkspaceEntry;
  "scene.read": SceneReads[keyof SceneReads];
  "scene.undo": SceneUndone;
  "scene.restore": SceneRestored;
  "preview.show": null;
  "preview.hide": null;
  "preview.go": null;
  "preview.probe": boolean;
  "preview.back": null;
  "preview.reload": null;
  "preview.still": PreviewStill | null;
  "preview.at": PickedElement | null;
  "preview.live": null;
  "webdoc.show": null;
  "webdoc.hide": null;
  "webdoc.retry": null;
  "webdoc.still": PreviewStill | null;
  "preview.outside": PreviewOutside;
  "terminal.list": TerminalList;
  "terminal.open": Terminal;
  "terminal.close": null;
  "terminal.running": TerminalRunning;
  "terminal.input": null;
  "terminal.resize": null;
  "own.pullRequest": OwnSession;
  "own.checks": OwnSession;
  "own.fixPullRequest": OwnSession;
  "own.stopPullRequestFix": OwnSession;
  "own.checkLog": OwnSessionCheckLog;
  "own.review": OwnSessionReviews;
  "own.reviewSteps": OwnSessionReviewSteps;
  "own.reviewStep": OwnSessionReviewStepWhole;
  "own.reviewRound": OwnSessionReview;
  "own.askReview": OwnSessionReviews;
  "own.skipReview": OwnSessionReviews;
  "own.stopReview": OwnSessionReviews;
  "own.fixReview": OwnSessionReviews;
  "own.create": OwnSession;
  "own.model": OwnSessionModelReply;
  "own.retry": OwnSession;
  "own.resume": OwnSession;
  "own.branches": OwnSessionBranch[];
  "own.stopHelpers": OwnSession;
  "own.ending": Ending;
  "own.find": OwnSession | null;
  "own.end": OwnSession;
  "chat.media": { mediaType: ImageType; bytes: Uint8Array };
  "task.pictures": TaskPictures;
  "document.words": { words: string; html: boolean; whole: boolean };
  "skill.words": { words: string };
  "documents.find": DocFound;
  "document.pictures": TaskPictures;
  /** `state` and `error`: only with `wait`, and only while the message is still on the list. */
  "chat.send": { operationId: string; messageId: string; state?: OutgoingMessage["state"]; error?: Failure | null };
  "chat.retry": null;
  "chat.edit": { text: string; attachments?: Hanging[] };
  "operation.dismiss": null;
  "command.run": CommandOutcome;
  "turn.stop": { turnId: string | null; runId?: string };
  "operation.look": OperationStanding;
  "draft.read": { text: string };
  "draft.under": { drafts: Array<{ key: string; text: string }> };
  "draft.write": null;
  /** Null: nothing was kept. */
  "place.read": { text: string | null };
  "place.write": null;
  "look.set": null;
  "external.open": null;
  "picture.copy": null;
  "picture.save": { id: string; name: string };
  "picture.reveal": null;
}

/** `window.evoloop`, the only thing the preload script puts on the page. */
export interface DesktopBridge {
  request<N extends RequestName>(name: N, input: RequestInput<N>): Promise<Reply<RequestValues[N]>>;
  /** Calls `onMessage` with the present value, then with every change, until the returned function is called. */
  subscribe<T extends Topic>(topic: T, onMessage: (message: TopicMessage<T>) => void): () => void;
}

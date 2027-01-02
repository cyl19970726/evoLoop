import { requestSchemas, topicSchema, type Failure, type Look, type Reply, type RequestName, type RequestValues, type Topic } from "../shared/bridge";
import type { z } from "zod";
import type { OwnSession, OwnSessionModelReply } from "@evoloop/contracts/own-sessions";
import type { SceneRestored, SceneUndone } from "@evoloop/contracts/scene";
import type { Client } from "./client";
import { previewOpener } from "./preview-outside";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { imageKind, NotSaved, saveInto } from "./save-picture";

type Parsed<N extends RequestName> = z.output<(typeof requestSchemas)[N]>;
type Handlers = { [N in RequestName]: (input: Parsed<N>) => Reply<RequestValues[N]> | Promise<Reply<RequestValues[N]>> };

const invalid: Failure = { code: "INVALID_REQUEST", message: "页面发来的请求不对。" };
const gone: Failure = { code: "SPACE_GONE", message: "这个项目已经不在打开状态。" };
const done = { ok: true as const, value: null };

/** Only these leave for the person's own browser. Never file:, never another application's scheme. */
export function externalAddress(value: string): string | null {
  try { const url = new URL(value); return (url.protocol === "https:" && !url.username && !url.password) || url.protocol === "mailto:" ? url.href : null; }
  catch { return null; }
}

/** What pictures need of this computer. Electron's, in the application (main.ts). */
export interface Computer {
  copyPicture(png: Uint8Array): Promise<void>;
  downloads(): string;
  reveal(path: string): void;
  look?(next: Look): void;
}
const noComputer: Computer = { copyPicture: () => Promise.reject(new Error("none")), downloads: () => { throw new Error("none"); }, reveal: () => undefined };
const notSaved: Record<NotSaved["code"], string> = { TOO_LARGE: "超过 20 MB，没有存。", NOT_AN_IMAGE: "这不是图片，没有存。", NAME_TAKEN: "“下载”里同名的太多了，没有存。" };
const notCopied: Failure = { code: "NOT_COPIED", message: "没复制成" };

const placeOf = ({ page, id }: { page: string; id?: string | undefined }) => id ? `${page}:${id}` : page;

/** Every request a page can make, checked before anything is done with it. `openPreview`: what the preview shows, whose address only this side knows. */
export function requestHandler(client: Client, openExternal: (url: string) => Promise<void>, openPreview: (url: string) => Promise<void> = async () => undefined,
  computer: Computer = noComputer) {
  const outside = previewOpener(client, openPreview);
  /** Where each picture saved since the start stands, to show it again. The page holds only the id. */
  const saved = new Map<string, string>();
  const inSpace = <T>(spaceId: string, work: (space: NonNullable<ReturnType<Client["opened"]>>) => T): Reply<T> => {
    const space = client.opened(spaceId);
    return space ? { ok: true, value: work(space) } : { ok: false, error: gone };
  };
  /** For work that has an answer of its own. */
  const flat = <T>(spaceId: string, work: (space: NonNullable<ReturnType<Client["opened"]>>) => T): T | { ok: false; error: Failure } => {
    const space = client.opened(spaceId);
    return space ? work(space) : { ok: false, error: gone };
  };
  const handlers: Handlers = {
    "account.login": input => client.login(input.address, input.token),
    "account.logout": input => client.logout(input.spaceId, input.discardUnsent),
    "account.dismissNotice": () => { client.dismissNotice(); return done; },
    "storage.acknowledge": () => { client.acknowledgeUnreadable(); return done; },
    "space.select": input => client.select(input.spaceId),
    "link.retry": async input => await client.retry(input.spaceId) ? done : { ok: false, error: gone },
    "network.back": () => { client.networkBack(); return done; },
    "resource.refresh": input => inSpace(input.spaceId, space => { space.engine.refresh(input.ref); return null; }),
    "draft.read": input => inSpace(input.spaceId, space => ({ text: space.store.draft(input.key) })),
    "draft.under": input => inSpace(input.spaceId, space => ({ drafts: space.store.draftsUnder(input.prefix) })),
    "draft.write": input => inSpace(input.spaceId, space => { space.store.typed(input.key, input.text); return null; }),
    "place.read": input => inSpace(input.spaceId, space => ({ text: space.store.place(placeOf(input)) })),
    "place.write": input => flat(input.spaceId, async space => {
      space.store.setPlace(placeOf(input), input.text);
      // Writing never throws (a full disk, say): whether it is there is read back, for the page that must not go on without it.
      return space.store.place(placeOf(input)) === input.text ? done : { ok: false, error: { code: "NOT_KEPT", message: "没能记在这台电脑上。" } };
    }),
    "look.set": async ({ look }) => { computer.look?.(look); return done; },
    "external.open": async input => {
      const url = externalAddress(input.url);
      if (!url) return { ok: false, error: invalid };
      await openExternal(url);
      return done;
    },
    "picture.copy": async ({ png }) => {
      if (imageKind(png) !== "image/png") return { ok: false, error: notCopied };
      return computer.copyPicture(png).then(() => done, () => ({ ok: false as const, error: notCopied }));
    },
    "picture.save": async ({ name, bytes }) => {
      try {
        const folder = computer.downloads(), written = await saveInto(folder, name, bytes), id = randomUUID();
        saved.set(id, join(folder, written));
        return { ok: true, value: { id, name: written } };
      } catch (error) {
        // Never the error's own text: it may hold a path.
        return { ok: false, error: error instanceof NotSaved ? { code: error.code, message: notSaved[error.code] } : { code: "NOT_SAVED", message: "没存成" } };
      }
    },
    "picture.reveal": ({ id }) => {
      const path = saved.get(id);
      if (!path) return { ok: false, error: { code: "NOT_SAVED", message: "找不到刚才存的那一份。" } };
      computer.reveal(path);
      return done;
    },
    "chat.older": input => inSpace(input.spaceId, space => { space.engine.older(input.target); return null; }),
    "chat.away": input => inSpace(input.spaceId, space => { space.engine.away(input.target, input.away); return null; }),
    "chat.entry": async input => { const space = client.opened(input.spaceId); return space ? space.engine.entry(input.sessionKey, input.turnId, input.nativeItemId) : { ok: false, error: gone }; },
    "chat.media": async input => { const space = client.opened(input.spaceId); return space ? space.engine.media(input.sessionKey, input.mediaId, input.variant) : { ok: false, error: gone }; },
    "task.pictures": async input => { const space = client.opened(input.spaceId); return space ? space.engine.pictures(input.taskId) : { ok: false, error: gone }; },
    "skill.words": input => flat(input.spaceId, space => space.engine.skillWords(input)),
    "document.words": async input => { const space = client.opened(input.spaceId); return space ? space.engine.documentWords(input.documentId, input.revisionId) : { ok: false, error: gone }; },
    "document.pictures": input => flat(input.spaceId, space => space.engine.documentPictures(input.documentId, input.revisionId)),
    "documents.find": async ({ spaceId, ...asked }) => { const space = client.opened(spaceId); return space ? space.engine.findDocuments(asked) : { ok: false, error: gone }; },
    "search.cached": ({ spaceId }) => inSpace(spaceId, space => space.store.searchCache()),
    "search.visit": ({ spaceId, target }) => inSpace(spaceId, space => { space.store.searchVisit(target); return null; }),
    "search.titles": ({ spaceId, query }) => flat(spaceId, space => space.engine.searchTitles(query)),
    "search.restore": ({ focus }) => { client.preview?.restoreSearchFocus(focus); return done; },
    "chat.send": input => flat(input.spaceId, space => space.engine.send(input.target, input.content, input.whenBusy, input.fromBox, input.wait, input.operationId, input.attachments)),
    "chat.attach": ({ spaceId, seatId, name, mediaType, bytes }) => flat(spaceId, space => space.engine.attach(seatId, { name, mediaType, bytes })),
    "own.attach": ({ spaceId, name, mediaType, bytes }) => flat(spaceId, space => space.engine.attachFirst({ name, mediaType, bytes })),
    "chat.uploadsTo": ({ spaceId, seatId }) => flat(spaceId, space => space.engine.uploadsTo(seatId)),
    "chat.retry": input => flat(input.spaceId, space => space.engine.retry(input.operationId)),
    "chat.edit": input => flat(input.spaceId, space => space.engine.edit(input.operationId, input.into)),
    "chat.withdraw": input => flat(input.spaceId, space => space.engine.withdraw(input.seatId, input.messageId)),
    "operation.dismiss": input => inSpace(input.spaceId, space => { space.engine.dismiss(input.operationId); return null; }),
    "command.run": input => flat(input.spaceId, space => space.engine.run(input.command)),
    "turn.stop": ({ spaceId, sessionId, runId, turnId, current }) => flat(spaceId, space => space.engine.stop(sessionId, { runId, seen: turnId, current })),
    "scene.read": input => flat(input.spaceId, space => space.engine.readScene(input.sessionId, input.read)),
    "scene.undo": ({ spaceId, sessionId, ...body }) => flat(spaceId, space => space.engine.act<SceneUndone>(`/sessions/${sessionId}/scene/undo`, body)),
    "scene.restore": ({ spaceId, sessionId, undoId, ...body }) => flat(spaceId, space => space.engine.act<SceneRestored>(`/sessions/${sessionId}/scene/undo/${undoId}/restore`, body)),
    "own.pullRequest": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.act<OwnSession>(`/own-sessions/${id}/pull-request`, body)),
    "own.checks": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/checks`, body)),
    "own.fixPullRequest": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/checks/fix`, body)),
    "own.stopPullRequestFix": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/checks/fix/stop`, body)),
    "own.checkLog": input => flat(input.spaceId, space => space.engine.checkLog(input.id, input.url)),
    "own.review": input => flat(input.spaceId, space => space.engine.reviews(input.id)),
    "own.askReview": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnReview(`/own-sessions/${id}/review`, body)),
    "own.skipReview": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnReview(`/own-sessions/${id}/review/skip`, body)),
    "own.stopReview": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnReview(`/own-sessions/${id}/review/stop`, body)),
    "own.fixReview": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnReview(`/own-sessions/${id}/review/fix`, body)),
    "own.create": input => flat(input.spaceId, space => space.engine.actOnSession("/own-sessions", input.create)),
    "own.model": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.act<OwnSessionModelReply>(`/own-sessions/${id}/model`, body)),
    "own.retry": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/retry`, body)),
    "own.resume": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/resume`, body)),
    "own.find": input => flat(input.spaceId, space => space.engine.findOwn(input.id)),
    "own.branches": input => flat(input.spaceId, space => space.engine.branches(input.repository, input.q)),
    "own.stopHelpers": ({ spaceId, id, ...body }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/stop-helpers`, body)),
    "own.ending": input => flat(input.spaceId, space => space.engine.ending(input.id)),
    "own.end": ({ spaceId, id, end }) => flat(spaceId, space => space.engine.actOnSession(`/own-sessions/${id}/end`, end)),
    "terminal.list": input => flat(input.spaceId, space => space.engine.listTerminals(input.sessionId)),
    "terminal.open": input => flat(input.spaceId, space => space.engine.openTerminal(input.sessionId, input.open)),
    "terminal.close": input => flat(input.spaceId, space => space.engine.closeTerminal(input.sessionId, input.id)),
    "terminal.running": input => flat(input.spaceId, space => space.engine.runningInTerminal(input.sessionId, input.id)),
    "terminal.input": ({ spaceId, sessionId, id, data }) => flat(spaceId, async space => await space.engine.typeInTerminal(sessionId, id, data)
      ? { ok: true, value: null } : { ok: false, error: { code: "NOT_SENT", message: "刚才打的没送到。" } }),
    "terminal.resize": ({ spaceId, sessionId, id, cols, rows }) => inSpace(spaceId, space => { space.engine.resizeTerminal(sessionId, id, cols, rows); return null; }),
    "preview.show": ({ spaceId, sessionId, ...input }) => inSpace(spaceId, () => { client.preview?.show(spaceId, sessionId, input); return null; }),
    "preview.hide": ({ spaceId, sessionId }) => inSpace(spaceId, () => { client.preview?.hide(spaceId, sessionId); return null; }),
    "preview.go": ({ spaceId, sessionId, ...input }) => inSpace(spaceId, () => { client.preview?.go(spaceId, sessionId, input); return null; }),
    "preview.probe": async ({ spaceId, sessionId, ...input }) => client.opened(spaceId) ? { ok: true, value: await client.preview?.probe(spaceId, sessionId, input) ?? false } : { ok: false, error: gone },
    "preview.back": ({ spaceId, sessionId }) => inSpace(spaceId, () => { client.preview?.back(spaceId, sessionId); return null; }),
    "preview.reload": ({ spaceId, sessionId, ...input }) => inSpace(spaceId, () => { client.preview?.reload(spaceId, sessionId, input); return null; }),
    "preview.live": ({ spaceId, sessionId }) => inSpace(spaceId, () => { client.preview?.live(spaceId, sessionId); return null; }),
    "preview.still": async ({ spaceId, sessionId }) => client.opened(spaceId) ? { ok: true, value: await client.preview?.still(spaceId, sessionId) ?? null } : { ok: false, error: gone },
    "preview.at": async ({ spaceId, sessionId, ...point }) => client.opened(spaceId) ? { ok: true, value: await client.preview?.at(spaceId, sessionId, point) ?? null } : { ok: false, error: gone },
    "webdoc.show": ({ spaceId, rect, zoom, ...of }) => inSpace(spaceId, space => { client.webdoc?.show({ spaceId, ...of }, { rect, zoom }, () => space.engine.webdoc(of.documentId, of.revisionId)); return null; }),
    "webdoc.hide": input => inSpace(input.spaceId, () => { client.webdoc?.hide(input); return null; }),
    "webdoc.retry": input => inSpace(input.spaceId, () => { client.webdoc?.retry(input); return null; }),
    "webdoc.still": async input => client.opened(input.spaceId) ? { ok: true, value: await client.webdoc?.still(input) ?? null } : { ok: false, error: gone },
    "preview.outside": ({ spaceId, sessionId, agreed }) => outside(spaceId, sessionId, agreed),
    "operation.look": input => flat(input.spaceId, space => space.engine.look(input.operationId, input.kind)),
  };
  return async (name: unknown, input: unknown): Promise<Reply<unknown>> => {
    if (typeof name !== "string" || !Object.hasOwn(requestSchemas, name)) return { ok: false, error: invalid };
    const parsed = requestSchemas[name as RequestName].safeParse(input);
    if (!parsed.success) return { ok: false, error: invalid };
    try { return await (handlers[name as RequestName] as (value: unknown) => Reply<unknown> | Promise<Reply<unknown>>)(parsed.data); }
    // Never the error's own text: it may hold a path or an address.
    catch { return { ok: false, error: { code: "CLIENT_ERROR", message: "客户端内部出错。" } }; }
  };
}
export const parseTopic = (value: unknown): Topic | null => { const parsed = topicSchema.safeParse(value); return parsed.success ? parsed.data as Topic : null; };

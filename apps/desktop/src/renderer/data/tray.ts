/**
 * What hangs on a box: pictures and files on their way up to the seat's Session, and those that cannot go. Kept per box while the window lives, so
 * an upload goes on while the person looks elsewhere. What has gone up is also written beside the draft (shared/attach.ts): it is there after a
 * restart, without its bytes.
 */
import { useMemo, useSyncExternalStore } from "react";
import { MEDIA_LIMITS } from "@evoloop/contracts/session-media";
import type { LinkView } from "../../shared/bridge";
import { cleared, firstUploads, fitName, goUpAgain, hangingKey, imageTypeOf, pastedName, readHanging, refused, writeHanging, type Attached, type Hanging } from "../../shared/attach";
import type { Pointed } from "../../shared/pointed";
import { ask, topicValue, watchTopic } from "./store";

export interface Tile {
  id: string;
  name: string;
  kind: "image" | "file";
  byteSize: number | null;
  /** While they are here: what goes up, and goes up again after the seat changed its main Session. */
  file: Uint8Array<ArrayBuffer> | null;
  mediaType: string | null;
  /** The picture, shown from its bytes. */
  url: string | null;
  sent: Hanging | null;
  /** Why it cannot go: a few words, and the service's own where it said some. `passing`: it never went on, and leaves by itself. */
  bad: { said: string; why: string | null; passing: boolean } | null;
}
export interface Shown {
  tiles: readonly Tile[];
  /** Send was pressed while something was going up: the words go when that is done. */
  armed: boolean;
  trouble: string | null;
  /** `trouble` is for want of a connection: it is said until there is one. */
  cut: boolean;
  /** Send was pressed with more on the box than one message takes. It goes by itself once enough are taken off. */
  over: boolean;
}
export interface Offer { file: File; folder: boolean }
export interface Gate { closed: "offline" | "new-session" | null; takesImages: boolean | null | undefined }

/** What a drop brought. A folder is one too, so that it can be said to be one: it must be asked for before the event is over. */
export const dropped = (data: DataTransfer): Offer[] => [...data.items].flatMap(item => {
  if (item.kind !== "file") return [];
  const entry = item.webkitGetAsEntry(), folder = !!entry?.isDirectory, file = item.getAsFile() ?? (folder ? new File([], entry!.name) : null);
  return file ? [{ file, folder }] : [];
});

const gone = { said: "图没了，重贴", why: null, passing: false };
/** What counts toward the number one message takes: all that hangs, but what never went on. */
const counted = (tiles: readonly Tile[]): number => tiles.filter(tile => !tile.bad?.passing).length;
const notUp = (code: string): string => code === "IMAGE_INPUT_UNSUPPORTED" ? "它看不了图" : code === "OFFLINE" ? "现在离线" : "没传上去";

/** Spaces whose service was found not to take pictures with words. Forgotten when the connection goes: it may be another one that answers next. */
const old = new Set<string>();
export const takesNone = (spaceId: string): boolean => old.has(spaceId);
export function markOld(spaceId: string): void {
  if (old.has(spaceId)) return;
  old.add(spaceId);
  const topic = { kind: "link" as const, spaceId };
  const leave = watchTopic<typeof topic, LinkView>(topic, () => {
    const state = (topicValue(topic) as LinkView | undefined)?.state;
    if (state !== "offline" && state !== "stopped") return;
    old.delete(spaceId);
    HangingBox.askAgain(spaceId);
    leave();
  }, (_, message) => message);
}

const kept = (item: Hanging): Tile => ({ id: item.mediaId, name: item.name, kind: item.kind, byteSize: item.byteSize, file: null, mediaType: null, url: null, sent: item,
  bad: cleared(item.uploadedAt, Date.now(), item.sessionId ? 7 : 1) ? gone : null });

export class HangingBox {
  private static readonly all = new Map<string, HangingBox>();
  /** `seatId` null: a box nothing can go on, which only says so. `firstUploads`: the new-session page's, whose things go up before there is a seat. */
  static of(spaceId: string, draftKey: string, seatId: string | null): HangingBox {
    const name = `${spaceId}:${draftKey}:${seatId}`;
    let box = HangingBox.all.get(name);
    if (!box) HangingBox.all.set(name, box = new HangingBox(spaceId, draftKey, seatId));
    return box;
  }

  /** The connection went, and whoever answers next may take pictures: what was turned back for that is no longer crossed. Sending it asks. */
  static askAgain(spaceId: string): void {
    for (const box of HangingBox.all.values()) if (box.spaceId === spaceId) box.set({ tiles: box.value.tiles.map(tile => tile.sent && tile.bad?.said === "这个服务收不了图" ? { ...tile, bad: null } : tile) });
  }

  /** The place shown above the box, as it stands now, and how to take it away: what waits for an upload takes this one, not the one there was when
   * send was pressed. */
  above: { pointed: Pointed | null; point(next: Pointed | null): void } | null = null;
  private value: Shown = { tiles: [], armed: false, trouble: null, cut: false, over: false };
  private readonly listeners = new Set<() => void>();
  private going = false;
  /** What to do once nothing is on its way. */
  private after: (() => void) | null = null;
  private readonly read: Promise<void>;
  private constructor(private readonly spaceId: string, private readonly draftKey: string, private readonly seatId: string | null) {
    this.read = seatId === null ? Promise.resolve() : this.restore();
  }

  readonly shown = (): Shown => this.value;
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(next: Partial<Shown>): void {
    const value = { ...this.value, ...next };
    this.value = value.over && counted(value.tiles) <= MEDIA_LIMITS.attachmentsPerInput ? { ...value, over: false } : value;
    for (const listener of this.listeners) listener();
  }
  private change(id: string, next: Partial<Tile>): void { this.set({ tiles: this.value.tiles.map(tile => tile.id === id ? { ...tile, ...next } : tile) }); }
  private has(id: string): boolean { return this.value.tiles.some(tile => tile.id === id); }
  say(trouble: string | null, cut = false): void { if (this.value.trouble !== trouble || this.value.cut !== cut) this.set({ trouble, cut }); }
  /** One that cannot go holds the words until it is taken off; one that never went on leaves by itself and holds nothing. */
  held(): boolean { return this.value.tiles.some(tile => tile.bad && !tile.bad.passing); }
  /** Whether one message takes all that hangs here; if not, that is said. */
  fits(): boolean {
    const over = counted(this.value.tiles) > MEDIA_LIMITS.attachmentsPerInput;
    if (over) this.set({ over });
    return !over;
  }

  /** Something is still on its way up. */
  waiting(): boolean { return this.value.tiles.some(tile => !tile.sent && !tile.bad); }
  /** What words said now would carry. */
  carried(): Attached[] { return this.value.tiles.flatMap(({ sent, bad }) => { if (!sent || bad) return []; const { uploadedAt: _, ...attached } = sent; return [attached]; }); }

  private async restore(): Promise<void> {
    const reply = await ask("draft.read", { spaceId: this.spaceId, key: hangingKey(this.draftKey) });
    if (!reply.ok) return;
    const on = new Set(this.value.tiles.map(tile => tile.sent?.mediaId));
    const found = readHanging(reply.value.text).filter(item => !on.has(item.mediaId)).map(kept);
    if (found.length) this.set({ tiles: [...found, ...this.value.tiles] });
  }
  private persist(): void {
    if (this.seatId === null) return;
    void this.read.then(() => ask("draft.write", { spaceId: this.spaceId, key: hangingKey(this.draftKey), text: writeHanging(this.value.tiles.flatMap(tile => tile.sent ? [tile.sent] : [])) }));
  }

  /** Pasted, dropped or chosen. What cannot go on stands there for a moment and says why. */
  async offer(given: readonly Offer[], gate: Gate, pasted: boolean): Promise<void> {
    if (!given.length) return;
    const heads = await Promise.all(given.map(async ({ file, folder }) => ({ file, folder,
      type: folder ? null : imageTypeOf(new Uint8Array(await file.slice(0, 32).arrayBuffer().catch(() => new ArrayBuffer(0)))) })));
    await this.read;
    const why = refused(heads.map(head => ({ byteSize: head.file.size, folder: head.folder, image: !!head.type })),
      { hanging: counted(this.value.tiles), takesImages: gate.takesImages, closed: old.has(this.spaceId) ? "old-service" : gate.closed });
    const now = new Date(), names = this.value.tiles.map(tile => tile.name);
    const made = heads.map((head, index): Tile => {
      const name = fitName(pasted ? pastedName(head.file.name, head.type, now, names) : head.file.name);
      names.push(name);
      // A picture that does not go on is still seen under its cross, unless it is larger than any that is taken.
      const seen = why[index] && head.type && head.file.size <= MEDIA_LIMITS.imageBytes ? URL.createObjectURL(new Blob([head.file], { type: head.type })) : null;
      return { id: crypto.randomUUID(), name, kind: head.type ? "image" : "file", byteSize: head.file.size, file: null, mediaType: head.type ?? (head.file.type.slice(0, 100) || null),
        url: seen, sent: null, bad: why[index] ? { said: why[index], why: null, passing: true } : null };
    });
    this.set({ tiles: [...this.value.tiles, ...made] });
    // Read one at a time, in their order: an engine reads pictures in the order they went up.
    for (const [index, tile] of made.entries()) {
      if (tile.bad) continue;
      const { file, type } = heads[index]!;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (this.has(tile.id)) this.change(tile.id, { file: bytes, url: type ? URL.createObjectURL(new Blob([bytes], { type })) : null });
      } catch {
        // The words that waited for it are not sent without it.
        if (this.has(tile.id)) this.disarm();
        this.change(tile.id, { bad: { said: "读不出来", why: null, passing: false } });
      }
      void this.go();
    }
  }

  /** One after another: the next one starts when the one before has its answer. */
  private async go(): Promise<void> {
    if (this.going || this.seatId === null) return;
    this.going = true;
    for (;;) {
      const next = this.value.tiles.find(tile => !tile.sent && !tile.bad);
      if (!next?.file) break;
      const file = { spaceId: this.spaceId, name: next.name, ...next.mediaType ? { mediaType: next.mediaType } : {}, bytes: next.file };
      const reply = this.seatId === firstUploads ? await ask("own.attach", file) : await ask("chat.attach", { ...file, seatId: this.seatId });
      // Taken off meanwhile: what went up is left for the service to clear.
      if (!this.has(next.id)) continue;
      if (reply.ok) this.change(next.id, { sent: { ...reply.value, uploadedAt: new Date().toISOString() } });
      else {
        // The words that waited for it are not sent without it.
        this.disarm();
        this.change(next.id, { bad: { said: notUp(reply.error.code), why: reply.error.message, passing: false } });
      }
      this.persist();
    }
    this.going = false;
    void this.due();
  }

  /**
   * Nothing is on its way: the words that waited go now. To where the seat is now, asked again: what went up before it took another main Session
   * goes up once more first, and send stays pressed, to be taken back as before.
   */
  private async due(): Promise<void> {
    const run = this.after;
    if (!run || this.waiting()) return;
    // What goes with first words is in no Session, so there is none to ask about.
    if (this.seatId === firstUploads) { this.disarm(); return run(); }
    const reply = await ask("chat.uploadsTo", { spaceId: this.spaceId, seatId: this.seatId! });
    // Taken back meanwhile, or something is on its way again: whatever ends that comes here.
    if (this.after !== run || this.waiting()) return;
    if (!reply.ok) this.say(reply.error.message, reply.error.code === "OFFLINE");
    const there = reply.ok && this.ready(reply.value.sessionId);
    if (!there && this.waiting()) return;
    this.disarm();
    if (there) run();
  }
  arm(run: () => void): void { this.after = run; this.set({ armed: true }); void this.go(); void this.due(); }
  disarm(): void { this.after = null; if (this.value.armed) this.set({ armed: false }); }

  remove(id: string): void {
    const tile = this.value.tiles.find(item => item.id === id);
    if (!tile) return;
    if (tile.url) URL.revokeObjectURL(tile.url);
    this.set({ tiles: this.value.tiles.filter(item => item.id !== id) });
    if (tile.sent) this.persist();
    void this.due();
  }
  /** These went with the words. */
  take(mediaIds: ReadonlySet<string>): void {
    for (const tile of this.value.tiles) if (tile.url && tile.sent && mediaIds.has(tile.sent.mediaId)) URL.revokeObjectURL(tile.url);
    this.set({ tiles: this.value.tiles.filter(tile => !tile.sent || !mediaIds.has(tile.sent.mediaId)) });
    this.persist();
  }

  /** These went with the first words of a new session: handed out as they are, their bytes with them, for where those words may be taken back to. */
  lift(mediaIds: ReadonlySet<string>): Tile[] {
    const lifted = this.value.tiles.filter(tile => tile.sent && mediaIds.has(tile.sent.mediaId));
    this.set({ tiles: this.value.tiles.filter(tile => !lifted.includes(tile)) });
    this.persist();
    return lifted;
  }
  /** Lifted ones hang here, ahead of what does already, now in `sessionId`, under the IDs they had. */
  async put(lifted: readonly Tile[], sessionId: string): Promise<void> {
    await this.read;
    this.set({ tiles: [...lifted.map(tile => ({ ...tile, sent: { ...tile.sent!, sessionId } })), ...this.value.tiles] });
    this.persist();
  }

  /**
   * Before words are said: whether all that hangs here is where they will go. What is elsewhere, or was cleared by the service, goes up again from
   * its bytes (false: wait for it); without them it is marked, and nothing is said.
   */
  ready(current: string | null): boolean {
    const on = this.value.tiles.filter(tile => tile.sent && !tile.bad), now = Date.now();
    const moved = current ? goUpAgain(on.map(tile => ({ sessionId: tile.sent!.sessionId, bytes: !!tile.file })), current) : { again: [], lost: [] };
    const stale = on.flatMap((tile, index) => cleared(tile.sent!.uploadedAt, now) ? [index] : []);
    const lost = new Set([...moved.lost, ...stale.filter(index => !on[index]!.file)]), again = new Set([...moved.again, ...stale.filter(index => on[index]!.file)]);
    if (lost.size) {
      for (const index of lost) this.change(on[index]!.id, { bad: gone });
      return false;
    }
    for (const index of again) this.change(on[index]!.id, { sent: null });
    if (again.size) void this.go();
    return !again.size;
  }

  /**
   * Words that carried something were put back into this box: `carried` hangs here again, ahead of what hangs already. It is taken from the answer,
   * not read back: an upload that finishes meanwhile writes its own note of the box. `bad`: which of it cannot go, and why.
   */
  async back(carried: readonly Hanging[], bad: { said: string; why: string; ids: readonly string[] } | null): Promise<void> {
    await this.read;
    const on = new Set(this.value.tiles.map(tile => tile.sent?.mediaId));
    const tiles = [...carried.filter(item => !on.has(item.mediaId)).map(kept), ...this.value.tiles];
    this.set({ tiles: bad ? tiles.map(tile => tile.sent && bad.ids.includes(tile.sent.mediaId) ? { ...tile, bad: { said: bad.said, why: bad.why, passing: false } } : tile) : tiles });
    this.persist();
  }
}

export function useHanging(spaceId: string, draftKey: string, seatId: string | null): [Shown, HangingBox] {
  const box = useMemo(() => HangingBox.of(spaceId, draftKey, seatId), [spaceId, draftKey, seatId]);
  return [useSyncExternalStore(box.subscribe, box.shown), box];
}

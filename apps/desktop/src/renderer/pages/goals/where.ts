/**
 * Where the reader is on 目标与任务: the canvas or the list, which goal, which Task, how large. Kept by project and identity for coming back from a Task and for the next
 * time the application is opened. Only ids and numbers, no words of anybody.
 */
import { placesInOrder, type TaskPlace } from "../../../shared/goal-map";
import { ask } from "../../data/store";
import type { Size, View } from "./view";

/** By what stands in the middle of the window, so that a window of another size shows the same thing. */
export interface Middle { x: number; y: number; scale: number }
/** Something on the canvas, and how far its corner stood from the middle of the window, on the screen. */
export interface Held { key: string; x: number; y: number }
/** How a drawing stood in a window of this size. The coordinates of a drawing mean something only as long as nothing in it moves: `on` says what they were about, the first that is still there counts. */
export interface Place extends Middle { w: number; h: number; on: Held[] }
export interface Where {
  list: boolean; onlyOpen: boolean;
  /** Undefined: the whole. Null: the Tasks without a goal. */
  goal?: string | null;
  /** The Task whose card is open. */
  task: string | null;
  /** Null: all of it, as large as the window lets it. */
  whole: Place | null; one: Place | null;
  listTop: number;
  /** The list shows the Tasks of this place only; null: all of them. */
  only: TaskPlace | null;
}
export const nowhere: Where = { list: false, onlyOpen: false, task: null, whole: null, one: null, listTop: 0, only: null };

export const middleOf = (view: View, size: Size): Middle => ({ x: (size.w / 2 - view.x) / view.scale, y: (size.h / 2 - view.y) / view.scale, scale: view.scale });
export const viewOf = (at: Middle, size: Size): View => ({ x: size.w / 2 - at.x * at.scale, y: size.h / 2 - at.y * at.scale, scale: at.scale });

const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const held = (value: unknown): value is Held => { const { key, x, y } = (value ?? {}) as Partial<Held>; return typeof key === "string" && number(x) && number(y); };
const place = (value: unknown): Place | null => {
  const { x, y, scale, w, h, on } = (value ?? {}) as Partial<Place>;
  return number(x) && number(y) && number(scale) && scale > 0 ? { x, y, scale, w: number(w) ? w : 0, h: number(h) ? h : 0, on: Array.isArray(on) ? on.filter(held).map(({ key, x, y }) => ({ key, x, y })) : [] } : null;
};
/** Anything that is not what was written here is as nothing. */
export function readWhere(text: string | null): Where {
  let value: Partial<Record<keyof Where, unknown>> | null;
  try { value = JSON.parse(text ?? "null") as typeof value; } catch { value = null; }
  if (!value || typeof value !== "object") return nowhere;
  const { goal } = value;
  return { list: value.list === true, onlyOpen: value.onlyOpen === true, ...typeof goal === "string" || goal === null ? { goal } : {}, task: typeof value.task === "string" ? value.task : null,
    whole: place(value.whole), one: place(value.one), listTop: number(value.listTop) ? Math.max(0, value.listTop) : 0, only: placesInOrder.find(place => place === value.only) ?? null };
}
const here = new Map<string, Where>();
/** Undefined: not read yet, since the page was loaded. */
export const recalled = (spaceId: string): Where | undefined => here.get(spaceId);
export async function recall(spaceId: string): Promise<Where> {
  const reply = await ask("place.read", { spaceId, page: "goals" });
  const where = here.get(spaceId) ?? readWhere(reply.ok ? reply.value.text : null);
  here.set(spaceId, where);
  return where;
}
/** The main process has it at once: the application may be quit right after. */
export function keep(spaceId: string, where: Where): void { here.set(spaceId, where); void ask("place.write", { spaceId, page: "goals", text: JSON.stringify(where) }); }

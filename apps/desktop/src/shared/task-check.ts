/**
 * What the person has made of each place of a Delivery before it is sent: seen, or not right and in their own words. Kept on this computer like a draft, so for this
 * service, project and identity only, and gone at sign-out (which says that there is something). One draft for each Task, in it one part for each Delivery and
 * revision of the Task: what was ticked for one says nothing about another.
 */
/** By place: the condition's number from 1, as `conditionResults` has it, or a name of the page's own. */
export type PlaceMark = { seen: true } | { seen: false; /** Empty while the person has not written anything yet. */ words: string;
  /** The person has said it of the place. Without it the words are a draft, still in their box: leaving and coming back says nothing. */ said?: true };
export type TaskMarks = Readonly<Record<string, PlaceMark>>;
export interface DeliveryRef { taskId: string; deliveryId: string; taskRevisionId: string }

export const taskCheckKey = (taskId: string): string => `check:${taskId.toLowerCase()}`;
/** How much is kept of what was said of the places, in one draft: past it the oldest delivery's goes. Far less than a draft may hold. */
const most = 60_000;
type Kept = Record<string, Record<string, PlaceMark>>;
const partOf = ({ deliveryId, taskRevisionId }: DeliveryRef): string => `${deliveryId}:${taskRevisionId}`.toLowerCase();

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const markOf = (value: unknown): PlaceMark | null => !isRecord(value) ? null : value.seen === true ? { seen: true }
  : value.seen === false && typeof value.words === "string" ? { seen: false, words: value.words, ...value.said === true ? { said: true as const } : {} } : null;
/** What cannot be read as marks is left out; it was written by another version. */
function parse(text: string): Kept {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return {}; }
  const kept: Kept = {};
  for (const [part, marks] of Object.entries(isRecord(value) ? value : {})) for (const [place, mark] of Object.entries(isRecord(marks) ? marks : {})) {
    const read = markOf(mark);
    if (read) (kept[part] ??= {})[place] = read;
  }
  return kept;
}
const written = (kept: Kept): string => Object.keys(kept).length ? JSON.stringify(kept) : "";

export const marksIn = (text: string, of: DeliveryRef): TaskMarks => parse(text)[partOf(of)] ?? {};
/** The page's own place for "these went out and nothing says yet what became of them". */
export const sentPlace = "sent";
/** Whether something was marked for another Delivery or revision and never went out: it counts for nothing now. */
export const marksElsewhere = (text: string, of: DeliveryRef): boolean => Object.entries(parse(text)).some(([part, marks]) => part !== partOf(of) && !marks[sentPlace]);
export function onlyOf(text: string, of: DeliveryRef): string {
  const part = partOf(of);
  // Words typed of another delivery stay until they are told as not sent (`wordsIn`); what was only ticked goes at once.
  return written(Object.fromEntries(Object.entries(parse(text)).flatMap(([key, marks]) => {
    const left = key === part || marks[sentPlace] ? marks : Object.fromEntries(Object.entries(marks).filter(([, mark]) => !mark.seen && mark.words.trim()));
    return Object.keys(left).length ? [[key, left]] : [];
  })));
}
/** The words typed for places and not handed in, by the Delivery and revision they are of. Those on their way (`sentPlace`) are asked after there. */
export const wordsIn = (text: string): Array<{ deliveryId: string; taskRevisionId: string; place: number; words: string }> => Object.entries(parse(text)).flatMap(([part, marks]) => {
  const [deliveryId = "", taskRevisionId = ""] = part.split(":");
  return marks[sentPlace] ? [] : Object.entries(marks).flatMap(([place, mark]) => !mark.seen && mark.words.trim() ? [{ deliveryId, taskRevisionId, place: Number(place), words: mark.words }] : []);
});
/** What went out and was not yet heard about, by the Delivery and revision it is of (`part`). */
export const partsSent = (text: string): Array<{ part: string; words: string }> => Object.entries(parse(text)).flatMap(([part, marks]) => { const mark = marks[sentPlace]; return mark && !mark.seen ? [{ part, words: mark.words }] : []; });
export const withoutPart = (text: string, part: string): string => { const { [part]: _, ...others } = parse(text); return written(others); };
/** `mark` null: the place is as if not looked at. The marks of the oldest other Deliveries go when there is no room for all. */
export function withMark(text: string, of: DeliveryRef, place: string, mark: PlaceMark | null): string {
  const { [partOf(of)]: before = {}, ...others } = parse(text), { [place]: _, ...marks } = before;
  if (mark) marks[place] = mark;
  const all = (rest: Array<[string, Record<string, PlaceMark>]>) => written({ ...Object.fromEntries(rest), ...Object.keys(marks).length ? { [partOf(of)]: marks } : {} });
  let rest = Object.entries(others);
  while (rest.length && all(rest).length > most) rest = rest.slice(1);
  return all(rest);
}
/** After the service took it. */
export const withoutMarks = (text: string, of: DeliveryRef): string => withoutPart(text, partOf(of));

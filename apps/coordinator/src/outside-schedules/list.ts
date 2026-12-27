// The list of what runs on a timer of the computer (docs/architecture/outside-schedules.md): written by hand beside the private configuration, read again every time.
import { isAbsolute } from "node:path";
import { z } from "zod";
import { isValidTimeZone } from "@evoloop/contracts/stage-projection";
import { rules as saidOf } from "../configuration-sections.js";

/** A name that is not known is a value too: somebody may have put a path in its place. */
const rules = (issues: z.core.$ZodIssue[]) => saidOf(issues.map(issue => issue.code === "unrecognized_keys" ? { ...issue, message: "a field that is not known" } : issue));

const line = (max: number) => z.string().trim().min(1).max(max).refine(text => !/[\r\n]/.test(text), "one line only");
const file = z.string().max(4096).refine(path => isAbsolute(path) && !path.includes("\0"), "not a full path");
/** Its name goes on a command line. */
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/, "not a label of launchd");
const timeZone = z.string().max(64).refine(isValidTimeZone, "not an IANA time zone name");

const bellSchema = z.strictObject({ timeZone, state: file, log: file });
const entrySchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "small letters, digits, dots and dashes only"), title: line(80), keeper: line(40),
  /** Whose records and alerts it is; `everywhere`: every project of the instance sees it, as with what is done for the whole computer. */
  project: z.uuid().toLowerCase(), everywhere: z.boolean().default(false),
  /** Not in order for an hour, it goes to the person the project belongs to as well. */
  critical: z.boolean().default(false),
  when: z.union([z.literal("always"), z.strictObject({ everyMinutes: z.number().int().min(1).max(44_640) }),
    z.strictObject({ daily: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "not a time of the day"), timeZone })]),
  lateMinutes: z.number().int().min(1).max(1440),
  read: z.strictObject({ result: file.optional(), touched: file.optional(), bell: z.string().max(64).optional(), key: line(64).optional(), launchd: label.optional() }),
}).superRefine((entry, context) => {
  const { when, read } = entry, wrong = (message: string) => context.addIssue({ code: "custom", path: ["read"], message });
  const dated = [read.result, read.touched, read.bell].filter(way => way !== undefined).length;
  if (when === "always") { if (dated || !read.launchd || read.key !== undefined) wrong("one that is always there is read from launchd alone"); return; }
  if (dated !== 1) wrong("one of result, touched and bell, which say when it ran");
  if ((read.bell === undefined) !== (read.key === undefined)) wrong("bell and key go together");
  if (read.bell !== undefined && (!("daily" in when) || read.launchd !== undefined)) wrong("what a bell calls is daily, and has no program of its own");
});
export type Entry = z.output<typeof entrySchema>;
export type Bell = z.output<typeof bellSchema>;
export interface List {
  entries: Entry[];
  bells: Map<string, Bell>;
  /** How many entries are left out for a mistake. */
  wrong: number;
  /** Where the mistakes are and which rule they break: never a value. */
  mistakes: string;
  /** The keys of each bell that the list knows, also from entries with a mistake: a time somebody did write down is no surprise. */
  keys: Map<string, Set<string>>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** Null: it makes no sense as a whole. */
export function readList(text: string): List | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!isObject(raw) || !Array.isArray(raw.schedules) || Object.keys(raw).some(key => key !== "schedules" && key !== "bells") || raw.bells !== undefined && !isObject(raw.bells)) return null;
  const list: List = { entries: [], bells: new Map(), wrong: 0, mistakes: "", keys: new Map() }, mistakes: string[] = [];
  // A bell goes by its place in the messages: its name is a value too.
  Object.entries(raw.bells ?? {}).forEach(([name, value], index) => {
    const parsed = bellSchema.safeParse(value);
    if (parsed.success) list.bells.set(name, parsed.data); else mistakes.push(`bells.${index}: ${rules(parsed.error.issues)}`);
  });
  const ids = raw.schedules.map(entry => isObject(entry) ? entry.id : undefined);
  raw.schedules.forEach((value: unknown, index: number) => {
    const read = isObject(value) && isObject(value.read) ? value.read : {};
    if (typeof read.bell === "string" && typeof read.key === "string") list.keys.set(read.bell, (list.keys.get(read.bell) ?? new Set()).add(read.key.trim()));
    const parsed = entrySchema.safeParse(value);
    const mistake = !parsed.success ? rules(parsed.error.issues)
      : ids.filter(id => id === parsed.data.id).length > 1 ? "id: more than one with it"
        : parsed.data.read.bell !== undefined && !list.bells.has(parsed.data.read.bell) ? "read.bell: no such bell, or one with a mistake" : null;
    if (mistake === null) list.entries.push(parsed.data!); else { list.wrong++; mistakes.push(`schedules.${index}: ${mistake}`); }
  });
  list.mistakes = mistakes.join("; ").slice(0, 2000);
  return list;
}

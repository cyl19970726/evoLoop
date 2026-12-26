import { z } from "zod";
import { isValidTimeZone } from "@evoloop/contracts/stage-projection";

/** The IANA name of the time zone a project lives by, or null when none is written for it. */
export type ProjectTimeZone = (projectId: string) => Promise<string | null>;
export interface ProjectTimeZones {
  projectTimeZones: Array<{ projectId: string; timeZone: string }>;
  /** Which entries were left out and why: paths and rules, never values. */
  projectTimeZonesError: string | null;
}
const entrySchema = z.strictObject({ projectId: z.uuid(), timeZone: z.string().min(1).max(64).refine(isValidTimeZone, "not an IANA time zone name") });

/**
 * `projectTimeZones` of the private configuration. An entry with a mistake counts as not written, and so do all entries of a project that has more than
 * one: nobody can say which is meant. The entries of other projects stand.
 */
export function readProjectTimeZones(value: unknown): ProjectTimeZones {
  if (value === undefined) return { projectTimeZones: [], projectTimeZonesError: null };
  if (!Array.isArray(value)) return { projectTimeZones: [], projectTimeZonesError: "Invalid projectTimeZones configuration, no project has a time zone: not a list" };
  const wrong: string[] = [], read = value.flatMap((entry, index) => {
    const parsed = entrySchema.safeParse(entry);
    if (parsed.success) return [{ ...parsed.data, index }];
    wrong.push(...parsed.error.issues.map(issue => `${[index, ...issue.path].join(".")}: ${issue.message}`));
    return [];
  });
  const once = read.filter(({ projectId, index }) => {
    if (read.filter(other => other.projectId.toLowerCase() === projectId.toLowerCase()).length === 1) return true;
    wrong.push(`${index}: more than one for this project`);
    return false;
  });
  return { projectTimeZones: once.map(({ projectId, timeZone }) => ({ projectId, timeZone })),
    projectTimeZonesError: wrong.length ? `Invalid projectTimeZones configuration, these count as not written: ${wrong.slice(0, 5).join("; ")}`.slice(0, 1000) : null };
}

/**
 * Reads the file again for every question, so a change needs no restart. While the file cannot be read, what it said last still holds: "none is
 * written" would be another answer. A mistake is logged once, not at every reading.
 */
export function projectTimeZoneReader(first: ProjectTimeZones, load: () => Promise<ProjectTimeZones>, log: (line: string) => void): ProjectTimeZone {
  let known: ProjectTimeZones = { projectTimeZones: [], projectTimeZonesError: null };
  const take = (now: ProjectTimeZones) => {
    if (now.projectTimeZonesError && now.projectTimeZonesError !== known.projectTimeZonesError) log(now.projectTimeZonesError);
    known = now;
  };
  take(first);
  return async projectId => {
    const now = await load().catch(() => null);
    if (now) take(now);
    return known.projectTimeZones.find(entry => entry.projectId.toLowerCase() === projectId.toLowerCase())?.timeZone ?? null;
  };
}

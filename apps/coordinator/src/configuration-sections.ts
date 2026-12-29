// One mistake in the private configuration stops the section it is in, and not the whole file. What a section that is wrong does:
//  - one that says who may do what is closed: nobody may, and what it said before does not count (CLOSES, RUNTIME_CLOSES);
//  - numbers and switches stay as they last were right (KEEPS, and what is left of `runtime`);
//  - where nothing written means no limit, the whole file is refused as before (everything else).
import type { z } from "zod";

/** Closed when wrong. Nothing written in one of them allows nothing. */
const CLOSES = new Set(["sessionMessages", "directInputs", "residentQueue", "scheduling", "automaticAcceptance", "flowCheckSenders", "methodResultReviewers",
  "leaderResultNotices", "repositories", "feishu", "knowledge", "messageConnectors", "improvementTasks", "numbers", "workRules"]);
const RUNTIME_CLOSES = new Set(["grants", "delegationTemplates", "browserRead"]);
/** Without a last good one they are not there: ten minutes, and no alert goes out. */
const KEEPS = new Set(["sessionStallMinutes", "alerts"]);
/** The alerts go on only to where the file still sends them: whoever turned them off, or was changing the address, does not want them at the old one. */
const alertsGoOn = (now: unknown, before: unknown): boolean =>
  isObject(now) && isObject(before) && now.enabled !== false && JSON.stringify(now.outlet) === JSON.stringify(before.outlet);
/** Without these `runtime` has no limit, or somebody else signs: a mistake in one refuses the file, also while a last good `runtime` is there. */
const RUNTIME_REFUSES = new Set(["materialCli", "dailyBudget", "contextBudget", "blockedVersions"]);
/** What the service reads once, at its start: corrected later, it is there after a restart. */
const READ_AT_START = new Set(["sessionStallMinutes", "scheduling", "methodResultReviewers", "repositories", "feishu", "knowledge", "messageConnectors",
  ...[...RUNTIME_CLOSES].map(key => `runtime.${key}`)]);
/** Read at the start and never again: wrong while the service runs, what stood there at its start is still in use. */
const ONLY_AT_START = new Set(["methodResultReviewers", "repositories", "feishu", "knowledge"]);

const INVALID = "Invalid integration configuration";
/** The whole file is refused. `sections`: where it is wrong, as far as that can be said; `detail`: paths and rules, never values, for the log alone. */
export class ConfigurationRefused extends Error {
  constructor(readonly sections: readonly string[] = [], readonly detail = "") {
    super(`${INVALID}: check the external file and schema; values are not logged.${sections.length ? ` Wrong: ${sections.join(", ")}.` : ""}`);
    this.name = "ConfigurationRefused";
  }
}
/**
 * What a reader of a closed section gets, as from a file that cannot be read. Never an empty section: that would say that a right was taken away, or that
 * no rule was written, and some readers act on that (a Run is rejected for good, another identity sends).
 */
export class ConfigurationSectionClosed extends Error {
  constructor(readonly section: string) {
    super(`${INVALID}: the section ${section} is wrong and stays closed until it is corrected; one that was wrong at the start of the service, until a restart.`);
    this.name = "ConfigurationSectionClosed";
  }
}
/** What is written there is not known now, and may be right at the next look: whoever counts failures and gives up after some does not count this one. */
export const configurationUnknown = (error: unknown): boolean => error instanceof ConfigurationSectionClosed || error instanceof ConfigurationRefused;
/** The same for a person who asked for what depends on it: a code, and words without values. Null: the error is about something else. */
export const configurationWrong = (error: unknown): { code: string; words: string } | null =>
  error instanceof ConfigurationSectionClosed ? { code: "CONFIGURATION_SECTION_CLOSED", words: `实例的私有配置里“${error.section}”这一段写错了，请实例管理员改好。` }
    : error instanceof ConfigurationRefused ? { code: "CONFIGURATION_REFUSED", words: "实例的私有配置现在读不了，请实例管理员改好。" } : null;
/**
 * `closed`: nobody may; `previous`: as it last was right; `unset`: as if it were not written; `partly`: only the wrong entries are left out.
 * `detail` has paths and rules, never values.
 */
export interface SectionProblem { section: string; state: "closed" | "previous" | "unset" | "partly"; detail: string }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** Where it is wrong and how, never what stands there. */
export const rules = (issues: readonly z.core.$ZodIssue[], from = 0): string =>
  issues.slice(0, 5).map(issue => `${issue.path.slice(from).join(".") || "(root)"}: ${issue.message}`).join("; ").slice(0, 1000);

/** What the numbers and switches said when they last were right, as written in the file. */
export type LastGood = Map<string, unknown>;

/** Reads `raw` section by section. Throws `ConfigurationRefused` when a mistake cannot be kept to its section. */
export function readSections<S extends z.ZodType>(schema: S, raw: unknown, last: LastGood): { value: z.output<S>; problems: SectionProblem[] } {
  if (!isObject(raw)) throw new ConfigurationRefused([], "not an object");
  const tried: Record<string, unknown> = { ...raw }, problems: SectionProblem[] = [];
  for (;;) {
    const parsed = schema.safeParse(tried);
    if (parsed.success) {
      const replaced = new Set(problems.map(problem => problem.section));
      for (const key of [...KEEPS, "runtime"]) if (!replaced.has(key)) last.set(key, raw[key]);
      return { value: parsed.data, problems };
    }
    const bySection = new Map<string, z.core.$ZodIssue[]>();
    for (const issue of parsed.error.issues) {
      const [head, inner] = issue.path.map(String), nested = head === "runtime" && inner !== undefined && (RUNTIME_CLOSES.has(inner) || RUNTIME_REFUSES.has(inner));
      const section = nested ? `runtime.${inner}` : head ?? "";
      bySection.set(section, [...bySection.get(section) ?? [], issue]);
    }
    const known = (section: string) => CLOSES.has(section) || KEEPS.has(section) || section === "runtime" || RUNTIME_CLOSES.has(section.replace(/^runtime\./, ""));
    const beyond = [...bySection.keys()].filter(section => !known(section) || problems.some(problem => problem.section === section) ||
      // Not even an object, or never read rightly: nobody can say what it limits.
      section === "runtime" && (!isObject(raw.runtime) || !last.has("runtime")));
    if (beyond.length) throw new ConfigurationRefused(beyond.filter(Boolean), rules(beyond.flatMap(section => bySection.get(section)!)));
    // The part of `runtime` that closes first: what is left is judged without it.
    const inner = [...bySection].filter(([section]) => section.startsWith("runtime."));
    for (const [section, issues] of inner.length ? inner : bySection) {
      if (section === "runtime") {
        const before = last.get("runtime"), now = tried.runtime as Record<string, unknown>;
        // What the file does say rightly of who may, who signs and what limits it counts. What it does not say is as it was then: a misspelt limit would read
        // as none.
        if (!isObject(before)) delete tried.runtime;
        else tried.runtime = { ...Object.fromEntries(Object.entries(before).filter(([key]) => !RUNTIME_CLOSES.has(key))),
          ...Object.fromEntries(Object.entries(now).filter(([key]) => RUNTIME_CLOSES.has(key) || RUNTIME_REFUSES.has(key))),
          // Turned off is turned off, whatever else is wrong beside it.
          ...(now.enabled === false ? { enabled: false } : {}) };
        problems.push({ section, state: "previous", detail: rules(issues, 1) });
      } else if (section.startsWith("runtime.")) {
        const key = section.slice("runtime.".length), runtime = { ...tried.runtime as Record<string, unknown> };
        if (key === "browserRead") delete runtime[key]; else runtime[key] = [];
        tried.runtime = runtime;
        problems.push({ section, state: "closed", detail: rules(issues, 2) });
      } else {
        const kept = KEEPS.has(section) && last.has(section) && (section !== "alerts" || alertsGoOn(raw.alerts, last.get("alerts")));
        if (kept) tried[section] = last.get(section); else delete tried[section];
        problems.push({ section, state: kept ? "previous" : KEEPS.has(section) ? "unset" : "closed", detail: rules(issues, 1) });
      }
    }
  }
}

const withoutClosed = new WeakMap<object, Record<string, unknown>>();
/** From now on whoever reads `key` is refused. It is left out of a copy and of JSON. */
export function closeSection(target: object, key: string, section: string): void {
  // What stands there is what is left without the section: nothing.
  withoutClosed.set(target, { ...withoutClosed.get(target), [key]: (target as Record<string, unknown>)[key] });
  Object.defineProperty(target, key, { configurable: true, enumerable: false, get() { throw new ConfigurationSectionClosed(section); } });
}
/**
 * The same configuration with nothing in its closed sections, for what the service sets up once at its start: such a part is then not there. Whoever is less
 * strict, or acts, when a section is empty reads the configuration itself.
 */
export function whatStands<T extends object>(configuration: T): T {
  const open = { ...configuration, ...withoutClosed.get(configuration) } as Record<string, unknown>;
  for (const key of ["runtime", "team"]) if (isObject(open[key])) open[key] = whatStands(open[key]);
  return open as T;
}
/** For a reader that allows no more, and does nothing else, without the section. */
export function orWithout<T>(read: () => T, without: T): T {
  try { return read(); } catch (error) { if (error instanceof ConfigurationSectionClosed) return without; throw error; }
}

/** The identity file is away for a moment while somebody writes it. From here on that is no moment any more. */
const AWAY_MS = 60_000;
/**
 * Names in the configuration are looked up in the identity file. While it cannot be read, what it last said counts, so that a wrong name is not called right
 * for it. The log says so once; /health names the file, as `identityFile`, when it lasts. `now` only goes forward: a clock set back does not end the minute.
 */
export function againstIdentities<T>(read: () => Promise<T>, atStart: T, log: (line: string) => void, now: () => number = () => performance.now()) {
  let last = atStart, away: number | null = null;
  return async (problems: (identities: T) => readonly SectionProblem[]): Promise<SectionProblem[]> => {
    try {
      last = await read();
      if (away !== null) log("身份文件又读到了。");
      away = null;
    } catch (error) {
      // Its message may have a path, or what stands in the file.
      if (away === null) log(`身份文件没读到，先按上次的（${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : "unknown error")}）。`);
      away ??= now();
    }
    return [...problems(last), ...away !== null && now() - away >= AWAY_MS
      ? [{ section: "identityFile", state: "previous" as const, detail: "cannot be read for a minute or more; names are looked up in what it last said" }] : []];
  };
}

/** What /health says about the private configuration: names of sections only, and `identityFile` for the file its names are looked up in. It is open to everyone. */
export interface ConfigurationState {
  state: "ok" | "partly" | "refused";
  /**
   * `wrong`: the whole file is refused because of it. `restart`: corrected, and there after a restart. `as_started`: wrong now, and until a restart, which
   * closes it, still in use as it was when the service started.
   */
  sections: Array<{ section: string; state: SectionProblem["state"] | "wrong" | "restart" | "as_started" }>;
}
/** Reads the file again at each question. A change is logged once, with paths and rules. */
export function configurationReport(atStart: readonly SectionProblem[], load: () => Promise<{ problems: readonly SectionProblem[] }>, log: (line: string) => void) {
  let said = "";
  const waiting = atStart.filter(problem => ["closed", "unset"].includes(problem.state) && READ_AT_START.has(problem.section)).map(problem => problem.section);
  return async (): Promise<ConfigurationState> => {
    let problems: readonly SectionProblem[] = [], result: ConfigurationState, refusal = "";
    try {
      ({ problems } = await load());
      const sections: ConfigurationState["sections"] = [...problems.map(({ section, state }) => ({ section,
        state: state === "closed" && ONLY_AT_START.has(section) && !waiting.includes(section) ? "as_started" as const : state })),
        ...waiting.filter(section => !problems.some(problem => problem.section === section)).map(section => ({ section, state: "restart" as const }))];
      result = { state: sections.length ? "partly" : "ok", sections };
    } catch (error) {
      if (error instanceof ConfigurationRefused && error.detail) refusal = ` ${error.detail}`;
      result = { state: "refused", sections: error instanceof ConfigurationRefused ? error.sections.map(section => ({ section, state: "wrong" as const })) : [] };
    }
    const line = result.sections.map(({ section, state }) => `${section} ${state}`).join(", ");
    // Another reason is a change too, though the state is the same: only the log has it.
    const now = result.state === "ok" ? "" : `Private configuration ${result.state}${line ? `: ${line}` : ""}.${problems.map(({ section, detail }) => ` ${section}: ${detail}`).join("")}${refusal}`;
    if (said !== now) log(now || "Private configuration: every section is right again.");
    said = now;
    return result;
  };
}

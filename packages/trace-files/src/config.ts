// Which folders are read, and by whom. Nothing is read unless it is named here; a scope written wrong is off by itself and says why.
import { isAbsolute, resolve } from "node:path";

export interface TraceFolder { path: string; startedIn: readonly string[]; only?: readonly string[] }
export interface TraceScope { projectId: string; readers: readonly string[]; folders: readonly TraceFolder[] }
export interface TraceConfig { stateDir: string; timeZone: string; scopes: readonly TraceScope[]; problems: readonly string[] }

/** Messages of this class are written here and hold no record text; any other error is reported by its code alone. */
export class TraceError extends Error { override name = "TraceError"; }

const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fail = (message: string): never => { throw new TraceError(message); };

function only(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) fail(`${where}里有不认识的字段，只认 ${allowed.join("、")}`);
}
function folderPath(value: unknown, where: string): string {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value.replace(/(?<=.)\/$/, "")) return fail(`${where}要写成绝对路径，中间不能有 .. 或多余的斜杠`);
  if (resolve(value) === "/") return fail(`${where}不能是根目录`);
  return resolve(value);
}
function names(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim()) || new Set(value).size !== value.length) return fail(`${where}要写成一列不重复的名字`);
  return value as string[];
}

function readScope(value: unknown): TraceScope {
  if (!isRecord(value)) return fail("要写成一段对象");
  only(value, ["projectId", "readers", "folders"], "这一格");
  if (typeof value.projectId !== "string" || !value.projectId.trim()) return fail("没写 projectId");
  if (!Array.isArray(value.folders) || !value.folders.length) return fail("没写 folders");
  const folders = value.folders.map((folder): TraceFolder => {
    if (!isRecord(folder)) return fail("folders 里每一项要写成一段对象");
    only(folder, ["path", "startedIn", "only"], "folders ");
    const startedIn = names(folder.startedIn, "startedIn ").map(path => folderPath(path, "startedIn "));
    if (!startedIn.length) return fail("startedIn 是空的，一个会话也不会收");
    const picked = folder.only === undefined ? undefined : names(folder.only, "only ");
    if (picked?.some(id => !SESSION.test(id))) return fail("only 里要写完整的会话编号");
    return { path: folderPath(folder.path, "path "), startedIn, ...(picked ? { only: picked } : {}) };
  });
  if (folders.some(folder => folders.some(other => other.path !== folder.path && inside(folder.path, other.path)))) return fail("folders 里有一个文件夹套在另一个里面");
  return { projectId: value.projectId, readers: names(value.readers, "readers "), folders };
}

/** Reads the `traces` part of a private configuration. Without `enabled: true` there is nothing to open. */
export function readTraceConfig(value: unknown): TraceConfig {
  const traces = isRecord(value) ? value.traces : undefined;
  if (traces === undefined) return fail("配置里没有 traces 这一段，轨迹库是关着的");
  if (!isRecord(traces)) return fail("traces 要写成一段对象");
  only(traces, ["enabled", "stateDir", "timeZone", "scopes"], "traces ");
  if (traces.enabled !== true) return fail("traces.enabled 不是 true，轨迹库是关着的");
  const stateDir = folderPath(traces.stateDir, "traces.stateDir ");
  const timeZone = traces.timeZone ?? "Asia/Shanghai";
  try { new Intl.DateTimeFormat("en", { timeZone: timeZone as string }); } catch { return fail("traces.timeZone 认不出来"); }
  if (!Array.isArray(traces.scopes)) return fail("traces.scopes 要写成一列");
  const scopes: TraceScope[] = [], problems: string[] = [];
  traces.scopes.forEach((item, index) => {
    try {
      const scope = readScope(item);
      if (scopes.some(other => other.projectId === scope.projectId)) fail("和前面一格的 projectId 一样");
      if (scope.folders.some(folder => stateDir === folder.path || stateDir.startsWith(`${folder.path}/`))) fail("stateDir 放在了要读的文件夹里");
      scopes.push(scope);
    } catch (error) { if (!(error instanceof TraceError)) throw error; problems.push(`第 ${index + 1} 格关着：${error.message}`); }
  });
  return { stateDir, timeZone: timeZone as string, scopes, problems };
}

export const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);
/** Whether this folder entry takes a session, judged by where the session was first opened and, when listed, by its number. */
export const takes = (folder: TraceFolder, session: string, startedIn: string): boolean =>
  folder.startedIn.some(root => inside(startedIn, root)) && (!folder.only || folder.only.includes(session));

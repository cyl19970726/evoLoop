// The files of an own Session's working directory as a web page asks for them, so that a page that was only written down can be looked at without a
// server of its own. Plain HTTP over a connection that was let in already (terminal/routes.ts); no port is opened. Read only, and nothing is kept.
//
// What is not given is one 404, whatever the reason: outside the directory, a name that begins with a dot, what git ignores. A link is judged by where it
// leads. This keeps a page from asking for more than the work itself; it is no wall against the Session, which has the whole computer.
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, relative, sep } from "node:path";
import { pipeline, type Duplex } from "node:stream";
import { inside } from "../terminal/processes.js";
import { git, GitError } from "./git.js";

export const PAGE_FILE_LIMIT = 20 * 1024 * 1024;
const text = (type: string) => `${type}; charset=utf-8`;
const TYPES: Record<string, string> = {
  html: text("text/html"), htm: text("text/html"), css: text("text/css"), js: text("text/javascript"), mjs: text("text/javascript"), json: text("application/json"), map: text("application/json"),
  webmanifest: text("application/manifest+json"), xml: text("application/xml"), svg: text("image/svg+xml"), txt: text("text/plain"), md: text("text/plain"), csv: text("text/csv"), vtt: text("text/vtt"),
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm", pdf: "application/pdf",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
};
/** There is no such file, or it is not to be read by whoever runs the service. Anything else that fails is not known, and is said to have failed. */
const ABSENT = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG", "EACCES", "EPERM", "ENXIO", "EOPNOTSUPP"]);
const absent = (error: unknown): null => { if (ABSENT.has((error as { code?: string }).code ?? "")) return null; throw error; };

/** The names in the address, or null when it is not a plain way down from the working directory. What follows `?` is the page's own. */
function namesOf(url: string): { names: string[]; directory: boolean } | null {
  const path = url.split("?", 1)[0]!;
  if (!path.startsWith("/")) return null;
  let names: string[];
  try { names = path.slice(1).split("/").map(decodeURIComponent); } catch { return null; }
  const directory = names.at(-1) === ""; if (directory) names.pop();
  return names.some(name => !name || name.startsWith(".") || /[/\\\0]/.test(name)) ? null : { names, directory };
}
/** Whether git ignores this path (both real): asked of the repository it is in, and of each one around that, up to the working directory's. */
async function ignored(root: string, path: string): Promise<boolean> {
  let asked = path;
  for (let at = dirname(path); ; at = dirname(at)) {
    if (at !== root && !await lstat(join(at, ".git")).catch(absent)) continue;
    const answer = await git(["check-ignore", "-q", "--", `./${relative(at, asked)}`], { cwd: at, answers: [0, 1], timeoutMs: 10_000 })
      .catch(error => { if (error instanceof GitError && /not a git repository \(or any/.test(error.message)) return { code: 1 }; throw error; });
    if (answer.code === 0) return true;
    if (at === root) return false;
    asked = at;
  }
}
type Found = { file: FileHandle; size: number; name: string } | "directory" | null;
async function find(cwd: string, names: string[]): Promise<Found> {
  const root = await realpath(cwd).catch(absent), path = root && await realpath(join(root, ...names)).catch(absent);
  if (!root || !path || !inside(root, path)) return null;
  if (path !== root && (relative(root, path).split(sep).some(name => name.startsWith(".")) || await ignored(root, path))) return null;
  // Not through a link put there meanwhile, and without waiting for the other end of a pipe.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(absent);
  if (!file) return null;
  const info = await file.stat().catch(async error => { await file.close(); throw error; });
  if (info.isFile()) return { file, size: info.size, name: path };
  await file.close();
  return info.isDirectory() ? "directory" : null;
}

async function answer(cwd: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const say = (status: number, words: string, headers: Record<string, string> = {}) => {
    response.writeHead(status, { "content-type": text("text/plain"), "content-length": Buffer.byteLength(words), ...headers }).end(request.method === "HEAD" ? undefined : words);
  };
  response.setHeader("cache-control", "no-store"); response.setHeader("x-content-type-options", "nosniff");
  if (request.method !== "GET" && request.method !== "HEAD") { say(405, "这里只能看，不能改", { allow: "GET, HEAD" }); return; }
  const asked = namesOf(request.url ?? "");
  let found = asked && await find(cwd, asked.names);
  if (found === "directory" && !asked!.directory) { say(302, "", { location: `/${asked!.names.map(encodeURIComponent).join("/")}/` }); return; }
  if (found === "directory") found = await find(cwd, [...asked!.names, "index.html"]);
  else if (found && asked!.directory) { await found.file.close(); found = null; }
  if (!found || found === "directory") { say(404, "没有这个文件"); return; }
  const { file, size, name } = found, type = TYPES[extname(name).slice(1).toLowerCase()];
  if (size > PAGE_FILE_LIMIT) { await file.close(); say(413, `文件超过 ${PAGE_FILE_LIMIT / 1024 / 1024} MB，这里不给看`); return; }
  response.writeHead(200, { "content-type": type ?? "application/octet-stream", "content-length": size, "accept-ranges": "none", ...type ? {} : { "content-disposition": "attachment" } });
  if (!size || request.method === "HEAD") { await file.close(); response.end(); return; }
  // As long as it was said to be: what is added meanwhile is left out, and a file that got shorter breaks the connection off instead of leaving the page waiting.
  pipeline(file.createReadStream({ end: size - 1 }), async function* (chunks: AsyncIterable<Buffer>) {
    let given = 0;
    for await (const chunk of chunks) { given += chunk.length; yield chunk; }
    if (given < size) throw new Error("the file got shorter while it was read");
  }, response, () => {});
}

/** Answers what is asked over `connection` from the files in `cwd`, until it ends. */
export function servePageFiles(connection: Duplex, cwd: string, failed: (error: unknown) => void): void {
  createServer((request, response) => {
    answer(cwd, request, response).catch(error => {
      failed(error);
      if (response.headersSent) response.destroy(); else response.writeHead(500, { "content-type": text("text/plain") }).end("没读成，再试一次");
    });
  }).emit("connection", connection);
}

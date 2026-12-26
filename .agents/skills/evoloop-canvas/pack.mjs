#!/usr/bin/env node
// Makes an evoLoop Document out of a canvas: the import request that `evoloop request document.import` sends. The canvas is asked, through its command
// line, for a folder to give away; what is evoLoop's own is only here: ids, hashes, the names a Document's files go by.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const CANVAS = fileURLToPath(new URL("../../../apps/canvas/bin/canvas.mjs", import.meta.url));
const HELP = `
  pack.mjs DIR --project UUID --author ACTOR --out 私有.json [--title 名字] [--reason 为什么] [--document UUID --expected-version N]
                                              做成 evoLoop 文档的导入请求
`;
/** What a Document may hold (packages/contracts, documentImportSchema). */
const MOST = { files: 50, bytes: 16 * 1024 * 1024 };
const MEDIA = { ".html": "text/html", ".htm": "text/html", ".json": "application/json", ".css": "text/css", ".md": "text/markdown", ".txt": "text/plain", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".avif": "image/avif", ".mp4": "video/mp4", ".webm": "video/webm", ".woff": "font/woff", ".woff2": "font/woff2" };
class Refused extends Error {}

/** @param {string} dir the canvas @param {Record<string, string | undefined>} flags */
async function pack(dir, flags) {
  if (!existsSync(CANVAS)) throw new Refused(`画布的程序不在 ${CANVAS}。这个技能要在 evoLoop 的仓库里用，仓库要有 apps/canvas`);
  for (const need of ["project", "author"]) if (!flags[need]) throw new Refused(`要 --${need}`);
  if (!!flags.document !== !!flags["expected-version"]) throw new Refused("改已有的文档要同时给 --document 和 --expected-version");
  const room = await mkdtemp(join(tmpdir(), "evoloop-canvas-pack-"));
  try {
    const from = join(room, "out");
    await promisify(execFile)(process.execPath, [CANVAS, "export", dir, "--format", "folder", "--out", from]).catch(error => { throw new Refused(String(error.stderr || error.message).trim()); });
    const paths = (await readdir(from, { recursive: true, withFileTypes: true })).filter(one => one.isFile()).map(one => join(one.parentPath, one.name).slice(from.length + 1).split("\\").join("/")).filter(path => !path.startsWith("canvas/.canvas/")).sort();
    // The entry is called target.html: that is what a task takes for the drawing to work from.
    const files = await Promise.all(paths.map(async path => ({ path: path === "index.html" ? "target.html" : path.replace(/^canvas\//, "target/"), body: await readFile(join(from, path)) })));
    const entry = files.find(one => one.path === "target.html"), assets = files.filter(one => one !== entry), all = files.reduce((sum, one) => sum + one.body.length, 0);
    if (!entry) throw new Refused("画布没有给出 index.html");
    if (assets.length > MOST.files) throw new Refused(`一份文档最多带 ${MOST.files} 个附件，这张有 ${assets.length} 个。按页拆成几张`);
    if (all > MOST.bytes) throw new Refused(`一份文档最多 16 MB，这张有 ${(all / 1024 / 1024).toFixed(1)} MB。先把图压小`);
    const title = flags.title ?? JSON.parse(files.find(one => one.path === "target/canvas.json")?.body.toString("utf8") ?? "{}").title ?? "画布";
    const uploads = /** @type {Array<{ blobId: string, base64: string }>} */ ([]);
    const put = (/** @type {Buffer} */ body) => { const blobId = randomUUID(); uploads.push({ blobId, base64: body.toString("base64") }); return { blobId, contentHash: createHash("sha256").update(body).digest("hex"), size: body.length }; };
    const { blobId: payloadRef, ...whole } = put(entry.body);
    const command = {
      projectId: flags.project, operationId: randomUUID(), documentId: flags.document ?? randomUUID(), revisionId: randomUUID(),
      format: "html", mediaType: "text/html", originalName: "target.html", author: flags.author, reason: flags.reason ?? (flags.document ? "画布改了" : "画布"),
      ...flags.document ? { mode: "revise", expectedVersion: Number(flags["expected-version"]) } : { mode: "create", title, kind: "spec" },
      source: { storage: "blob", payloadRef, ...whole, entrypoint: "target.html", assets: assets.map(({ path, body }) => ({ path, ...put(body), mediaType: MEDIA[/** @type {keyof typeof MEDIA} */ (extname(path).toLowerCase())] ?? "application/octet-stream" })) },
    };
    return { command, uploads, bytes: all };
  } finally { await rm(room, { recursive: true, force: true }); }
}

/** @param {string[]} args @returns {Promise<number>} what the program ends with */
async function main(args) {
  try {
    const { positionals: [dir], values } = parseArgs({ args, allowPositionals: true, options: Object.fromEntries(["project", "author", "out", "title", "reason", "document", "expected-version"].map(name => [name, { type: /** @type {const} */ ("string") }])) });
    if (!dir || !values.out) { process.stderr.write(HELP); return 2; }
    const { command, uploads, bytes } = await pack(dir, values), out = resolve(values.out);
    await writeFile(out, JSON.stringify({ command, uploads }), { mode: 0o600, flag: "wx" });
    process.stdout.write(`${out}\n文档 ${command.documentId}　修订 ${command.revisionId}　${uploads.length} 个文件，${(bytes / 1024 / 1024).toFixed(1)} MB\n`);
    return 0;
  } catch (error) { process.stderr.write(`${error instanceof Refused || error.code?.startsWith?.("ERR_PARSE_ARGS") ? error.message : error.stack}\n`); return 2; }
}

process.exitCode = await main(process.argv.slice(2));

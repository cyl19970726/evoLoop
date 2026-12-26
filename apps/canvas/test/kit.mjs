// What the tests share: throw-away folders and one small board.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { find, parse } from "../src/board/parse.mjs";

export const program = fileURLToPath(new URL("../bin/canvas.mjs", import.meta.url));
const made = [];
after(async () => { for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
export const fresh = async () => { const dir = await mkdtemp(join(tmpdir(), "canvas-")); made.push(dir); return dir; };
export const board = inside => `<!doctype html>\n<html><head><style>p > b { color: #a00 }</style></head>\n<body>\n<div style="width:600px;height:300px;font:16px sans-serif">\n  <h1 style="margin:0; color: #111">退款</h1>\n  <p>一共 <b>12</b> 笔</p>\n${inside ?? ""}</div>\n</body></html>\n`;
export const idOf = (html, tag) => find(parse(html).root, el => el.tag === tag).id;

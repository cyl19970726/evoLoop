// A canvas to give away: a folder whose index.html anyone can read without a program, and beside it the canvas itself, to be opened again. Goes on any
// website, into any archive, or through whatever a platform keeps its documents with.
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { INDEX, numbers } from "../board/format.mjs";
import { readText } from "../service/files.mjs";
import { CanvasError, TYPES } from "../service/folder.mjs";
import { goesAlong } from "../service/share.mjs";

/** @param {import("../service/folder.mjs").Folder} folder @param {import("./studio.mjs").Studio} studio @param {boolean} [words] what was said on it goes along @returns {Promise<Array<{ path: string, body: Buffer }>>} the page first */
export async function bundle(folder, studio, words = false) {
  const { index, files, unread, broken, trouble } = await folder.read(), boards = [...numbers(index).keys()];
  if (broken) throw new CanvasError(`${trouble[0]}。先把它改对`, "BROKEN");
  if (!boards.length) throw new CanvasError("画布还是空的", "EMPTY");
  const page = await studio.wall(boards, index);
  // Of the other files only those a board or the wall speaks of: what lies there unused is nobody's business elsewhere.
  const said = [...boards.map(path => files[path].text), JSON.stringify(index.notes)].join("\n");
  const others = (await folder.list()).filter(path => path !== INDEX && !files[path] && (unread[path] || TYPES[extname(path).toLowerCase()] && said.includes(basename(path))));
  return [
    { path: "index.html", body: Buffer.from(page) },
    { path: `canvas/${INDEX}`, body: Buffer.from(folder.withUnread(index, await readText(folder.at(INDEX)))) },
    ...boards.map(path => ({ path: `canvas/${path}`, body: Buffer.from(files[path].text) })),
    ...await Promise.all(others.map(async path => ({ path: `canvas/${path}`, body: await readFile(folder.at(path)) }))),
    ...(await goesAlong(folder, { words })).map(({ path, body }) => ({ path: `canvas/${path}`, body })),
  ];
}

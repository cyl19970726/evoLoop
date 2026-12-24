/**
 * The development server of the stand's repository (copied into it): the checkout page read from disk each time, and a WebSocket that counts, so a
 * preview through a tunnel can be told from a picture of one. Only on 127.0.0.1. It ends by itself when its directory is gone.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const root = process.cwd(), types = { html: "text/html", css: "text/css" };
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://localhost").pathname, name = path === "/" ? "checkout.html" : path.slice(1);
  if (path === "/big") { response.writeHead(200, { "content-type": "text/plain" }); response.end("x".repeat(5 * 1024 * 1024)); return; }
  if (path === "/slow") { setTimeout(() => { response.writeHead(200, { "content-type": "text/plain" }); response.end("慢的回应\n"); }, 3000); return; }
  if (!/^checkout\.(html|css)$/.test(name)) { response.writeHead(404); response.end("没有这个页面"); return; }
  response.writeHead(200, { "content-type": `${types[name.split(".")[1]]}; charset=utf-8`, "cache-control": "no-store" });
  response.end(readFileSync(join(root, "web", name)));
});
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let count = 0;
  const timer = setInterval(() => { const text = Buffer.from(`第 ${count += 1} 下`); socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text])); }, 1000);
  socket.on("error", () => {});
  socket.on("close", () => clearInterval(timer));
  socket.on("end", () => socket.end());
});
server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", () => console.log(`listening on http://127.0.0.1:${server.address().port}`));
setInterval(() => { if (!existsSync(root)) process.exit(0); }, 1000);

import { randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A page for one question. The word is not in it: its script measures the page as laid out and only then gets the word. */
export interface TrialPage { url: string; opened(): boolean; close(): Promise<void> }

export async function openTrialPage(word: string): Promise<TrialPage> {
  const token = randomUUID(), width = 211 + randomInt(180);
  let opened = false;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>今天的口令</title><link rel="icon" href="data:,">
<style>main{font:28px sans-serif;padding:60px}#bar{width:${width - 100}px;padding:0 50px;height:12px;background:#357}</style></head>
<body><main><div id="bar"></div><p id="said">正在取口令……</p></main>
<script>requestAnimationFrame(()=>{const w=Math.round(document.getElementById("bar").getBoundingClientRect().width);
fetch("word?w="+w).then(r=>r.text()).then(t=>{document.getElementById("said").textContent=t})})</script></body></html>`;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    response.setHeader("cache-control", "no-store");
    if (url.pathname === `/${token}/`) { response.setHeader("content-type", "text/html; charset=utf-8"); response.end(html); return; }
    if (url.pathname === `/${token}/word` && url.searchParams.get("w") === String(width)) {
      // A browser says where its own request comes from; a plain download does not.
      if (request.headers["sec-fetch-site"] === "same-origin") opened = true;
      response.setHeader("content-type", "text/plain; charset=utf-8"); response.end(`口令：${word}`); return;
    }
    response.statusCode = 404; response.end("没有这一页");
  });
  await new Promise<void>((ready, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ready); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${token}/`, opened: () => opened,
    close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }) };
}

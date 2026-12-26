import { z } from "zod";
export const PAGE_LIMITS = {
  htmlBytes: 512 * 1024, titleChars: 120, maxHeight: 1200,
  /** Live (not withdrawn, not expired) pages and their bytes per Session, and the bytes of all live pages of the instance. */
  perSession: 20, sessionBytes: 4 * 1024 * 1024, totalBytes: 128 * 1024 * 1024,
  /** A page expires after `defaultDays` unless the author asks for fewer (never more than `maxDays`). */
  defaultDays: 7, maxDays: 30,
  /** A link made for a signed-in reader stays valid this long. */
  readerLinkMinutes: 15,
} as const;
export const publishPageCommand = z.strictObject({
  title: z.string().trim().min(1).max(PAGE_LIMITS.titleChars),
  html: z.string().min(1).max(PAGE_LIMITS.htmlBytes),
  /** Content height the author measured in the preview; clamped for display. */
  height: z.number().int().min(1).max(100_000),
  /** Days the page stays readable; omitted: `PAGE_LIMITS.defaultDays`. */
  expiresInDays: z.number().int().min(1).max(PAGE_LIMITS.maxDays).optional(),
});
export type PublishPageCommand = z.infer<typeof publishPageCommand>;
/** What the timeline shows for "it drew this"; the link is the unguessable path on the pages origin. */
export interface PublishedPageRef {
  id: string; title: string; height: number; createdAt: string;
  /** Absent on older records: read it as `available`. A withdrawn or expired page has no content to open. */
  state?: "available" | "withdrawn" | "expired"; expiresAt?: string | null;
}
/** A short-lived link a signed-in reader gets to open one page: `url` is on the page origin and works until `expiresAt`. */
export interface PublishedPageLink { pageId: string; path: string; url: string | null; expiresAt: string }
export interface PublishedPageReceipt extends PublishedPageRef { token: string; path: string }

/** Problems that would make a page fail or escape its box; each is a sentence the author can act on. */
export function pageProblems(html: string): string[] {
  const problems: string[] = [];
  const size = new TextEncoder().encode(html).length;
  if (size > PAGE_LIMITS.htmlBytes) problems.push(`页面有 ${size} 字节，超过 ${PAGE_LIMITS.htmlBytes} 字节上限（本地图片要内嵌，图太大就缩小或去掉）`);
  const forbidden: Array<[RegExp, string]> = [
    [/<\s*base[\s>]/i, "不能用 <base>"], [/<\s*iframe[\s>]/i, "不能嵌套 <iframe>"], [/<\s*(?:object|embed)[\s>]/i, "不能用 <object>/<embed>"],
    [/<\s*meta[^>]+http-equiv\s*=\s*["']?\s*refresh/i, "不能用 <meta http-equiv=refresh> 跳转"],
    [/<\s*form[\s>]/i, "不能用 <form>（页面不能提交数据）"],
  ];
  for (const [pattern, message] of forbidden) if (pattern.test(html)) problems.push(message);
  const external = /(?:\bsrc|\bhref|\bposter|\baction)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\/|@import\s+(?:url\()?\s*["']?\s*(?:https?:)?\/\//i;
  if (external.test(html)) problems.push("不能引用外部地址（http/https）。页面不联网：图片请内嵌成 data: 地址，样式和脚本写在页面里");
  return problems;
}

const themeStyle = `<style id="evoloop-theme">:root{color-scheme:light dark;--bg:#ffffff;--fg:#1d1d1f;--muted:#6b7280;--accent:#2563eb;--border:#e5e7eb;--surface:#f6f7f9;--good:#15803d;--warn:#b45309;--bad:#b91c1c}@media (prefers-color-scheme:dark){:root{--bg:#16181d;--fg:#eceef2;--muted:#9aa3b2;--accent:#6ea8fe;--border:#2c313a;--surface:#1e2229;--good:#4ade80;--warn:#fbbf24;--bad:#f87171}}html,body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,system-ui,"PingFang SC",sans-serif}</style>`;
/**
 * A scroll that starts on the page's frame is heard by nobody around it: the frame's document takes the wheel and the touch, and the conversation
 * moves without knowing it was the reader. So the page says it, to whoever framed it: only that there is scrolling, only for a real hand, at most
 * ten times a second. Opened by itself (the command line's preview), it says nothing.
 */
export const PAGE_SCROLLING = "evoloop-scrolling";
const scrollWord = `<script>(()=>{const up=parent,clock=performance;if(up===window)return;let at=-100;const say=e=>{if(!e.isTrusted||clock.now()-at<100)return;at=clock.now();up.postMessage({type:"${PAGE_SCROLLING}"},"*")};for(const kind of["wheel","touchmove"])addEventListener(kind,say,{capture:true,passive:true})})()</script>`;
/**
 * Where a document begins: white space, comments, a doctype and `<?xml?>`, then its `<html>` and `<head>` if it opens with them, whatever their
 * attributes hold. A `<head` further on, in a script's words for one, is not the page's head.
 */
const opening = /^(?:\s|<!--(?:-?>|[\s\S]*?--!?>)|<!doctype[^>]*>|<\?[^>]*>)*(?:(<html(?=[\s/>])(?:=\s*(?:"[^"]*"|'[^']*'|(?!["'\s]))|[^>=])*>)(?:\s|<!--(?:-?>|[\s\S]*?--!?>))*)?(<head(?=[\s/>])(?:=\s*(?:"[^"]*"|'[^']*'|(?!["'\s]))|[^>=])*>)?/i;
/** The page as it is shown: `first`, then the theme and the word of scrolling, at the head of the document. Never before a doctype. */
export function withTheme(html: string, first = ""): string {
  const added = first + themeStyle + scrollWord;
  const [begun, root, head] = opening.exec(html)!;
  return begun + (root && !head ? `<head>${added}</head>` : added) + html.slice(begun.length);
}
/** Directives of the page origin's policy; the preview applies the ones a <meta> can carry so the author sees the same refusals. */
export const PAGE_CSP = ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data:", "font-src data:", "media-src data:", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"];
export const pageHeaders = (frameAncestors: string): Record<string, string> => ({
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": [...PAGE_CSP, `frame-ancestors ${frameAncestors}`, "sandbox allow-scripts"].join("; "),
  "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "cross-origin",
  "cache-control": "private, no-store", "x-robots-tag": "noindex",
});

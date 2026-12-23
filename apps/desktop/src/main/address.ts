import type { Failure } from "../shared/bridge";

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A service on this computer: reached without any network. */
export const isLocal = (origin: string): boolean => loopback.has(new URL(origin).hostname);

/** The origin to talk to, or why not. Plain http only to this computer: anywhere else the token would cross the network readable. */
export function serviceOrigin(input: string): { origin: string } | { error: Failure } {
  const text = input.trim();
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); }
  catch { return { error: { code: "ADDRESS_INVALID", message: "这个地址读不出来。" } }; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.username || url.password)
    return { error: { code: "ADDRESS_INVALID", message: "地址要以 https:// 开头，不带用户名和密码。" } };
  if (url.protocol === "http:" && !loopback.has(url.hostname))
    return { error: { code: "ADDRESS_INSECURE", message: "这个地址没有加密，令牌会被看到。请用 https:// 地址。" } };
  return { origin: url.origin };
}

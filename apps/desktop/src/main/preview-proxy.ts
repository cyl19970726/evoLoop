/**
 * The only way out of one preview. A proxy on this computer, on a port of its own and behind a password of its own, so that no other program uses
 * it. A name of this machine goes to the same port of the service's machine, over the tunnel; an outside address only as https, and never into
 * a private network. Nothing of the service's token passes here: it is put on the tunnel's own request, and nowhere else.
 */
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { Agent, createServer, request as send, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { BlockList, connect, isIP, isIPv4, type Socket } from "node:net";
import { pipeline, type Duplex } from "node:stream";

export interface ProxyDeps {
  /** A connection to a port of the service's machine; rejects when it is not given. */
  tunnel(port: number): Promise<Duplex>;
  /** A page could not be had: what to say of it. */
  refused?(message: string): void;
  /** For checks. */
  resolve?(host: string): Promise<string>;
}
export interface PreviewProxy { port: number; user: string; password: string; close(): void }

export function isLocalName(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return name === "localhost" || name.endsWith(".localhost") || name === "::1" || name === "0.0.0.0" || isIPv4(name) && name.startsWith("127.");
}

/** This computer, the networks around it, and whatever is not a single machine outside. */
const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
// The last three carry an IPv4 address inside them, which can be one of this network's.
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16]] as const) inside.addSubnet(net, bits, "ipv6");
export const isPrivate = (address: string): boolean => inside.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

const onward = (headers: IncomingHttpHeaders): IncomingHttpHeaders => Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith("proxy-")));
/** A page in a sandbox without `allow-modals` cannot open the print dialog, and neither can a frame inside it. Nothing else is taken from it. */
const sealed = "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-orientation-lock allow-presentation allow-downloads allow-top-navigation allow-storage-access-by-user-activation";
const escape = (text: string) => text.replace(/[&<>]/g, mark => mark === "&" ? "&amp;" : mark === "<" ? "&lt;" : "&gt;");

export async function startProxy(deps: ProxyDeps): Promise<PreviewProxy> {
  const user = "preview", password = randomBytes(24).toString("base64url"), expected = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  const resolve = deps.resolve ?? (async (host: string) => (await lookup(host)).address);
  const agent = new Agent({ keepAlive: true, maxSockets: 32 }), sockets = new Set<Duplex>();
  // Kept tunnels are kept by the port alone: every name of this machine leads to the same one.
  (agent as unknown as { createConnection: (options: { port: number | string }, done: (error: Error | null, socket?: Duplex) => void) => void }).createConnection =
    (options, done) => { deps.tunnel(Number(options.port)).then(socket => done(null, socket), (error: Error) => done(error)); };

  const refuse = (response: ServerResponse, message: string) => {
    deps.refused?.(message);
    response.writeHead(502, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(`<!doctype html><meta charset="utf-8"><title>打不开</title><p style="font:14px system-ui;padding:16px">${escape(message)}</p>`);
  };
  const forward = (incoming: IncomingMessage, response: ServerResponse, to: URL, again: boolean) => {
    const bodiless = incoming.method === "GET" || incoming.method === "HEAD";
    const out = send({ agent, host: "localhost", port: Number(to.port || 80), method: incoming.method, path: to.pathname + to.search, headers: onward(incoming.headers), setHost: false }, answer => {
      const own = answer.headers["content-security-policy"];
      // Two lines of it: a page is bound by both, its own and ours.
      const headers = { ...answer.headers, "content-security-policy": own === undefined ? sealed : [own, sealed] } as OutgoingHttpHeaders;
      // What a server says may not be sayable again (a status of two digits): that is its failure, not ours.
      try { response.writeHead(answer.statusCode!, headers); }
      catch { answer.destroy(); return refuse(response, `${to.host} 回的内容读不懂，没有显示。`); }
      // A server that goes away in the middle ends the page's answer too, or the page would wait for the rest for good.
      pipeline(answer, response, () => undefined);
    });
    out.on("error", () => {
      // A kept connection the server had closed meanwhile: once more, on a new one.
      if (again && bodiless && out.reusedSocket && !response.headersSent) return forward(incoming, response, to, false);
      if (response.headersSent) return void response.destroy();
      refuse(response, `打不开 ${to.host}：没有服务在听，或这个端口不是这个会话起的。`);
    });
    response.on("close", () => { if (!response.writableFinished) out.destroy(); });
    if (bodiless) out.end(); else incoming.pipe(out);
  };

  const server = createServer((incoming, response) => {
    if (incoming.headers["proxy-authorization"] !== expected) { response.writeHead(407, { "proxy-authenticate": 'Basic realm="preview"', "content-length": 0 }); return void response.end(); }
    let to: URL;
    try { to = new URL(incoming.url!); } catch { response.writeHead(400, { "content-length": 0 }); return void response.end(); }
    if (to.protocol !== "http:" || !isLocalName(to.hostname)) return refuse(response, "预览只打开本机的开发服务，和 https 的外网地址。");
    forward(incoming, response, to, true);
  });
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  const direct = async (host: string): Promise<Socket> => {
    const name = host.replace(/^\[|\]$/g, ""), address = isIP(name) ? name : await resolve(name);
    if (isPrivate(address)) throw new Error("inside");
    return new Promise((done, failed) => { const socket = connect({ host: address, port: 443 }, () => done(socket)); socket.once("error", failed); });
  };
  // WebSockets, and https, come as a request to be connected.
  server.on("connect", (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    if (incoming.headers["proxy-authorization"] !== expected) return void client.end('HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm="preview"\r\ncontent-length: 0\r\n\r\n');
    const [, host, port] = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(incoming.url ?? "") ?? [];
    const reached = !host ? Promise.reject(new Error("no address")) : isLocalName(host) ? deps.tunnel(Number(port)) : Number(port) === 443 ? direct(host) : Promise.reject(new Error("not here"));
    reached.then(other => {
      if (client.destroyed) return void other.destroy();
      sockets.add(other);
      other.on("error", () => client.destroy());
      other.on("close", () => sockets.delete(other));
      client.on("close", () => other.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) other.write(head);
      client.pipe(other).pipe(client);
    }, () => void client.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n"));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  return {
    port: (server.address() as { port: number }).port, user, password,
    close: () => { server.close(); agent.destroy(); for (const socket of sockets) socket.destroy(); sockets.clear(); },
  };
}

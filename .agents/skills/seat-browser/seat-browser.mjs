#!/usr/bin/env node
// seat-browser: a headless local browser for evoLoop seats (Codex or Claude sessions working in their own workspace).
//
// Each seat gets its own Chrome profile under <workspace>/.local/seat-browser/, never the owner's browser or cookies. The
// browser keeps running between commands (one tab, its page state and any sign-in stay in memory) and stops by itself after
// 30 idle minutes. Pages outside this machine are refused: `open` checks the address, and the browser itself sends every
// non-loopback request to a dead proxy, so a link or a script cannot leave either. That is a fence against wandering off,
// not a security sandbox: the seat's own shell can still reach the network.
//
// No dependencies: Node 22+ (global WebSocket) and an installed Chrome, Chromium or Edge, driven over the DevTools protocol.
// `node seat-browser.mjs guide` prints how to use it.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { mkdir, open, readFile, rm, stat, writeFile, rename } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "1.1.0";
const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
const IDLE_MINUTES = Number(process.env.SEAT_BROWSER_IDLE_MINUTES) > 0 ? Number(process.env.SEAT_BROWSER_IDLE_MINUTES) : 30;
const COMMAND_TIMEOUT_MS = 30_000;
const DEAD_PROXY = "http://127.0.0.1:9";
const PROXY_BYPASS = "<-loopback>;localhost;*.localhost;127.0.0.1;[::1]";
const MIN_WINDOW_WIDTH = 500;

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** Addresses the browser may open: loopback hosts, plus file:, data: and about:blank. */
export function localAddress(raw) {
  let url;
  try { url = new URL(raw); } catch { return { ok: false, reason: `not a full address: ${raw}` }; }
  if (url.protocol === "about:") return url.href === "about:blank" ? { ok: true, url } : { ok: false, reason: "only about:blank" };
  if (url.protocol === "file:" || url.protocol === "data:") return { ok: true, url };
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: `${url.protocol} addresses are not opened` };
  return loopbackHost(url.hostname) ? { ok: true, url } : { ok: false, reason: `${url.hostname} is not on this machine; seat-browser only opens local pages (127.0.0.1, localhost, [::1])` };
}

export function loopbackHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Where browsers keep their profiles on this machine: every Chrome, Edge, Brave, Arc, Vivaldi, Opera, Ego... lives under one of these, under
 * whatever name. A seat's profile is never there.
 */
export function ownerProfileRoots(home = homedir()) {
  return [join(home, "Library", "Application Support"), join(home, "Library", "Containers"), join(home, ".config")];
}

/** The real path, following links, of `path` or of the nearest part of it that exists, lower-cased: macOS paths ignore case. */
function realish(path) {
  let head = resolve(path), tail = "";
  for (;;) {
    try { return join(realpathSync(head), tail).toLowerCase(); } catch { /* not there yet */ }
    const up = dirname(head);
    if (up === head) return resolve(path).toLowerCase();
    tail = join(head.slice(up.length + (up.endsWith(sep) ? 0 : 1)), tail); head = up;
  }
}

export function refuseOwnerProfile(dir, home = homedir()) {
  const target = resolve(dir);
  try { if (lstatSync(target).isSymbolicLink()) throw new UsageError(`refusing to use ${target}: the profile folder is a link, and could lead to the owner's own browser`); }
  catch (error) { if (error instanceof UsageError) throw error; }
  const real = realish(target);
  for (const root of ownerProfileRoots(home)) {
    const base = realish(root);
    if (real === base || real.startsWith(base + sep)) throw new UsageError(`refusing to use ${target}: it is under ${root}, where the owner's own browsers keep their profiles`);
  }
  return target;
}

/** Command line: positional words plus --flags (--name value, --name=value, or a bare --flag). */
export function parseArgs(argv) {
  const words = [], flags = {};
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index];
    if (word === "--") { words.push(...argv.slice(index + 1)); break; }
    if (word.startsWith("--") && word.length > 2) {
      const eq = word.indexOf("=");
      if (eq > 0) { flags[word.slice(2, eq)] = word.slice(eq + 1); continue; }
      const name = word.slice(2), next = argv[index + 1];
      if (BOOLEAN_FLAGS.has(name) || next === undefined || next.startsWith("--")) flags[name] = true;
      else { flags[name] = next; index++; }
    } else words.push(word);
  }
  return { words, flags };
}
const BOOLEAN_FLAGS = new Set(["full", "append", "all", "gone", "help"]);

export function parseViewport(text) {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(String(text ?? ""));
  if (!match) throw new UsageError("viewport is WIDTHxHEIGHT, for example 1440x900 or 390x844");
  const width = Number(match[1]), height = Number(match[2]);
  if (width < 320 || width > 3840 || height < 320 || height > 2400) throw new UsageError("viewport must be between 320x320 and 3840x2400");
  return { width, height };
}

const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" }, Tab: { code: "Tab", keyCode: 9 }, Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 }, Delete: { code: "Delete", keyCode: 46 }, Space: { code: "Space", keyCode: 32, text: " ", key: " " },
  ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowDown: { code: "ArrowDown", keyCode: 40 }, ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 }, Home: { code: "Home", keyCode: 36 }, End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 }, PageDown: { code: "PageDown", keyCode: 34 },
};
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
/** "Shift+Tab", "Meta+a", "Enter" → { key, code, keyCode, text, modifiers }. */
export function parseKey(spec) {
  const parts = String(spec ?? "").split("+").filter(Boolean);
  if (!parts.length) throw new UsageError("press needs a key, for example Enter, Tab, Escape, ArrowDown or Shift+Tab");
  let modifiers = 0;
  for (const part of parts.slice(0, -1)) {
    if (!(part in MODIFIERS)) throw new UsageError(`unknown modifier ${part}; use Alt, Control, Meta or Shift`);
    modifiers |= MODIFIERS[part];
  }
  const last = parts.at(-1);
  if (KEYS[last]) return { key: KEYS[last].key ?? last, code: KEYS[last].code, keyCode: KEYS[last].keyCode, text: modifiers ? undefined : KEYS[last].text, modifiers };
  if (last.length === 1) {
    const upper = last.toUpperCase();
    return { key: last, code: /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(last) ? `Digit${last}` : "", keyCode: upper.charCodeAt(0), text: modifiers & ~MODIFIERS.Shift ? undefined : last, modifiers };
  }
  throw new UsageError(`unknown key ${last}; use one of ${Object.keys(KEYS).join(", ")} or a single character`);
}

export class UsageError extends Error {}
/** Something was done, and what came of it is not known. Closing and trying again, as after other errors, would do it once more. */
class UnsureError extends Error {}

// ---------------------------------------------------------------------------------------------------------------------
// Where things live

function workspaceRoot(cwd = process.cwd()) {
  try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || cwd; }
  catch { return cwd; }
}

export function statePaths(env = process.env, cwd = process.cwd()) {
  const base = env.SEAT_BROWSER_HOME ? resolve(env.SEAT_BROWSER_HOME) : join(workspaceRoot(cwd), ".local", "seat-browser");
  if (!isAbsolute(base)) throw new UsageError("SEAT_BROWSER_HOME must be an absolute path");
  const profile = refuseOwnerProfile(join(base, "profile"));
  return { base, profile, shots: join(base, "shots"), state: join(base, "state.json"), lock: join(base, "launch.lock") };
}

export function findChrome(env = process.env) {
  const candidates = [];
  if (env.SEAT_BROWSER_CHROME) candidates.push(env.SEAT_BROWSER_CHROME);
  if (env.EVOLOOP_CHROME) candidates.push(env.EVOLOOP_CHROME);
  if (platform() === "darwin") candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    join(homedir(), "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"));
  else for (const dir of (env.PATH ?? "").split(":").filter(Boolean))
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) candidates.push(join(dir, name));
  for (const path of candidates) if (path && existsSync(path)) return path;
  throw new UsageError("no Chrome, Chromium or Edge found; install one or set SEAT_BROWSER_CHROME (or EVOLOOP_CHROME) to its executable");
}

async function readState(paths) {
  try { return JSON.parse(await readFile(paths.state, "utf8")); } catch { return {}; }
}
async function writeState(paths, state) {
  await mkdir(paths.base, { recursive: true, mode: 0o700 });
  const temp = `${paths.state}.${process.pid}`;
  await writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temp, paths.state);
}

// ---------------------------------------------------------------------------------------------------------------------
// DevTools protocol client

class Cdp {
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((ok, fail) => {
      socket.addEventListener("open", ok, { once: true });
      socket.addEventListener("error", () => fail(new Error("could not connect to the browser")), { once: true });
    });
    return new Cdp(socket);
  }
  constructor(socket) {
    this.socket = socket; this.nextId = 1; this.pending = new Map(); this.listeners = new Set();
    socket.addEventListener("message", event => {
      const message = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8"));
      if (message.id && this.pending.has(message.id)) {
        const { ok, fail, timer, method } = this.pending.get(message.id);
        this.pending.delete(message.id); clearTimeout(timer);
        if (message.error) fail(new Error(`${method}: ${message.error.message}`)); else ok(message.result);
      } else if (message.method) for (const listener of this.listeners) listener(message);
    });
    socket.addEventListener("close", () => {
      for (const { fail, timer } of this.pending.values()) { clearTimeout(timer); fail(new Error("the browser closed the connection")); }
      this.pending.clear();
    });
  }
  send(method, params = {}, sessionId, timeout = COMMAND_TIMEOUT_MS) {
    const id = this.nextId++;
    return new Promise((ok, fail) => {
      // Sent into a closed connection it would be waited for, and nothing would ever answer.
      if (this.socket.readyState !== WebSocket.OPEN) return fail(new Error("the browser closed the connection"));
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error(`${method} timed out after ${timeout} ms`)); }, timeout);
      this.pending.set(id, { ok, fail, timer, method });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  waitFor(predicate, timeout) {
    return new Promise(ok => {
      const timer = setTimeout(() => { off(); ok(null); }, timeout);
      const off = this.on(message => { if (predicate(message)) { clearTimeout(timer); off(); ok(message); } });
    });
  }
  close() { try { this.socket.close(); } catch { /* already closed */ } }
}

// ---------------------------------------------------------------------------------------------------------------------
// Browser lifecycle

const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/**
 * Whether `pid` is still this profile's Chrome: its command line names our --user-data-dir. After Chrome dies its pid can go to any other
 * program of the same user (the coordinator, a Codex app-server, PostgreSQL); such a pid is never signalled, only forgotten.
 */
export function isOurChrome(pid, profile, ps = id => execFileSync("ps", ["-p", String(id), "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { return ps(pid).includes(`--user-data-dir=${profile}`); } catch { return false; }
}
const stopOurs = (pid, profile, signal) => { if (alive(pid) && isOurChrome(pid, profile)) { try { process.kill(pid, signal); } catch { /* gone */ } } };

async function devtoolsEndpoint(paths) {
  let text;
  try { text = await readFile(join(paths.profile, "DevToolsActivePort"), "utf8"); } catch { return null; }
  const [port, path] = text.split("\n").map(line => line.trim());
  if (!/^\d+$/.test(port ?? "") || !path?.startsWith("/devtools/browser/")) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
  } catch { return null; }
  return { port: Number(port), url: `ws://127.0.0.1:${port}${path}` };
}

/**
 * The app that answers on a debugging port of this machine, or null. Only a port can be named, and it is always asked for on loopback; the
 * address the answer itself names is not followed. `electron` is false for a browser: that could be the owner's own.
 */
export async function appOn(port) {
  try {
    const about = await (await fetch(`http://127.0.0.1:${port}/json/version`, { redirect: "error", signal: AbortSignal.timeout(1500) })).json();
    const { pathname } = new URL(about.webSocketDebuggerUrl);
    if (!pathname.startsWith("/devtools/browser/")) return null;
    return { port, url: `ws://127.0.0.1:${port}${pathname}`, electron: /\bElectron\//.test(about["User-Agent"] ?? "") };
  } catch { return null; }
}

/** What commands act on: the app this seat attached to, else its own browser if that runs. The address holds the app's own id, so another one on the same port is told apart. */
async function currentEndpoint(paths) {
  const { attached } = await readState(paths);
  if (!attached) return devtoolsEndpoint(paths);
  const app = await appOn(attached.port);
  if (app?.url !== attached.url) throw new UsageError(`the app on port ${attached.port} is gone${app ? " (another one answers there now)" : ""}; \`close\` goes back to your own browser`);
  return { ...app, attached: true, started: false };
}

export function chromeArgs(paths, viewport = DEFAULT_VIEWPORT, env = process.env) {
  return [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${paths.profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-extensions", "--disable-default-apps",
    "--disable-background-networking", "--disable-component-update", "--disable-domain-reliability", "--metrics-recording-only",
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,CertificateTransparencyComponentUpdater",
    "--password-store=basic", "--use-mock-keychain", "--mute-audio", "--hide-scrollbars", "--force-device-scale-factor=1",
    // Every request that is not to a loopback address goes to a proxy that is not there; Chrome sends loopback directly.
    // `<-loopback>` drops Chrome's implicit bypass list, which also lets link-local addresses (169.254/16, fe80::/10) go direct; loopback
    // is then named again, and nothing else.
    `--proxy-server=${DEAD_PROXY}`, `--proxy-bypass-list=${PROXY_BYPASS}`, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    `--window-size=${viewport.width},${viewport.height}`,
    ...(env.SEAT_BROWSER_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

async function withLaunchLock(paths, work) {
  await mkdir(paths.base, { recursive: true, mode: 0o700 });
  const started = Date.now();
  for (;;) {
    try { await mkdir(paths.lock); break; } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const info = await stat(paths.lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 60_000) { await rm(paths.lock, { recursive: true, force: true }); continue; }
      if (Date.now() - started > 45_000) throw new Error("another seat-browser command is starting the browser; try again");
      await sleep(200);
    }
  }
  try { return await work(); } finally { await rm(paths.lock, { recursive: true, force: true }); }
}

/** Starts Chrome and waits for its debugging port. When it does not come up, the error says how far it came, whether it still runs and what it printed last. */
export async function startChrome(chrome, paths, viewport = DEFAULT_VIEWPORT, waitMs = 20_000) {
  const printed = join(paths.base, "chrome.log"), out = await open(printed, "w", 0o600);
  let child;
  try { child = spawn(chrome, chromeArgs(paths, viewport), { detached: true, stdio: ["ignore", out.fd, out.fd] }); } finally { await out.close(); }
  child.unref();
  const why = async () => {
    const [port] = (await readFile(join(paths.profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n"), last = (await readFile(printed, "utf8").catch(() => "")).trim().split("\n").slice(-12).join("\n");
    return `${port ? `it wrote down port ${port}, which did not answer` : "it never wrote down its debugging port"}; ${last ? `the last it printed:\n${last}` : "it printed nothing"}`;
  };
  const deadline = Date.now() + waitMs;
  let endpoint = null;
  while (Date.now() < deadline && !(endpoint = await devtoolsEndpoint(paths))) {
    if (child.exitCode !== null || child.signalCode !== null || (child.pid && !alive(child.pid)))
      throw new Error(`Chrome exited while starting (${chrome}, ${child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode ?? "unknown"}`}): ${await why()}`);
    await sleep(150);
  }
  if (endpoint) return { child, endpoint };
  const running = alive(child.pid) ? "its process was still running" : "its process was gone", reason = await why();
  try { process.kill(child.pid); } catch { /* gone */ }
  throw new Error(`Chrome did not start within ${waitMs / 1000} s (${chrome}); ${running}; ${reason}`);
}

async function ensureBrowser(paths) {
  const existing = await currentEndpoint(paths);
  if (existing?.attached) return existing;
  if (existing) {
    // A watchdog that was killed is started again, so an idle browser still closes.
    const state = await readState(paths);
    if (state.pid && alive(state.pid) && isOurChrome(state.pid, paths.profile) && !(state.watchdog && alive(state.watchdog)))
      await writeState(paths, { ...state, watchdog: startWatchdog(paths, state.pid) });
    return { ...existing, started: false };
  }
  return withLaunchLock(paths, async () => {
    const again = await devtoolsEndpoint(paths);
    if (again) return { ...again, started: false };
    await mkdir(paths.profile, { recursive: true, mode: 0o700 });
    await writeFile(join(paths.base, ".gitignore"), "*\n").catch(() => undefined);
    await rm(join(paths.profile, "DevToolsActivePort"), { force: true });
    const state = await readState(paths);
    const viewport = state.viewport ?? DEFAULT_VIEWPORT;
    const chrome = findChrome();
    const { child, endpoint } = await startChrome(chrome, paths, viewport);
    const watcher = startWatchdog(paths, child.pid);
    await writeState(paths, { ...state, pid: child.pid, watchdog: watcher, chrome, startedAt: new Date().toISOString(), lastUsed: Date.now(), viewport, target: null });
    return { ...endpoint, started: true };
  });
}

/** A detached helper that closes this seat's browser after IDLE_MINUTES without a command. Returns its pid, kept in the state. */
function startWatchdog(paths, pid) {
  const helper = spawn(process.execPath, [fileURLToPath(import.meta.url), "__watchdog", paths.base, String(pid)],
    { detached: true, stdio: "ignore", env: { ...process.env } });
  helper.unref();
  return helper.pid ?? null;
}

async function watchdog(base, pidText) {
  const pid = Number(pidText);
  const paths = { ...statePaths({ SEAT_BROWSER_HOME: base }), base };
  for (;;) {
    await sleep(30_000);
    if (!alive(pid) || !isOurChrome(pid, paths.profile)) return;
    let state;
    try { state = JSON.parse(await readFile(paths.state, "utf8")); } catch { state = null; }
    // The state is gone (the workspace was removed or reset by hand): nothing else would ever close this browser.
    if (!state) { stopOurs(pid, paths.profile, "SIGTERM"); return; }
    if (state.pid !== pid) return;
    if (Date.now() - (state.lastUsed ?? 0) > IDLE_MINUTES * 60_000) {
      await closeBrowser(paths).catch(() => stopOurs(pid, paths.profile, "SIGTERM"));
      return;
    }
  }
}

/** Closes this seat's own browser. An app it is attached to is not its to close, also when the idle own browser goes meanwhile. */
async function closeBrowser(paths) {
  const endpoint = await devtoolsEndpoint(paths);
  const state = await readState(paths);
  if (endpoint) {
    const cdp = await Cdp.connect(endpoint.url);
    await cdp.send("Browser.close").catch(() => undefined);
    cdp.close();
  }
  for (let index = 0; index < 50 && state.pid && alive(state.pid) && isOurChrome(state.pid, paths.profile); index++) await sleep(100);
  if (state.pid) stopOurs(state.pid, paths.profile, "SIGKILL");
  await writeState(paths, { ...state, pid: null, ...(!state.attached && { target: null }) });
  return !!endpoint;
}

// ---------------------------------------------------------------------------------------------------------------------
// A page session: one attach per command, with console and network observation

/** An app's own page has a scheme of its own; these it only shows inside. */
const SHOWN_INSIDE = /^(https?|about|devtools|data):|^$/;

class PageSession {
  static async open(paths, { createIfMissing = true } = {}) {
    const endpoint = await ensureBrowser(paths);
    const cdp = await Cdp.connect(endpoint.url);
    const state = await readState(paths);
    const { targetInfos } = await cdp.send("Target.getTargets");
    const pages = targetInfos.filter(target => target.type === "page");
    // What an app shows inside is listed beside its own page, in no order.
    let target = pages.find(page => page.targetId === state.target) ?? (endpoint.attached && pages.find(page => !SHOWN_INSIDE.test(page.url))) ?? pages[0];
    if (!target) {
      if (endpoint.attached) { cdp.close(); throw new UsageError(`the app on port ${endpoint.port} has no window open`); }
      if (!createIfMissing) { cdp.close(); return null; }
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      target = { targetId, url: "about:blank" };
    }
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const session = new PageSession(paths, cdp, sessionId, target.targetId, state, endpoint);
    session.address = target.url;
    await session.enable();
    const viewport = state.viewport ?? DEFAULT_VIEWPORT;
    if (endpoint.attached) { /* its window keeps its own size */ }
    else if (viewport.width < MIN_WINDOW_WIDTH) await session.narrow(viewport);
    else if (endpoint.started) await fitViewport(session, viewport).catch(() => undefined);
    await writeState(paths, { ...state, target: target.targetId, lastUsed: Date.now() });
    return session;
  }
  constructor(paths, cdp, sessionId, targetId, state, { started, attached = false }) {
    Object.assign(this, { paths, cdp, sessionId, targetId, state, started, attached });
    this.messages = []; this.inflight = new Map(); this.lastNetwork = Date.now(); this.mainResponse = null; this.loaded = false;
    cdp.on(message => {
      if (message.sessionId !== sessionId) return;
      const { method, params } = message;
      if (method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(params.type))
        this.messages.push({ at: params.timestamp, level: params.type === "warning" ? "warning" : "error", text: params.args.map(describeArg).join(" ").slice(0, 600), where: frameWhere(params.stackTrace) });
      else if (method === "Runtime.exceptionThrown") {
        const details = params.exceptionDetails;
        this.messages.push({ at: params.timestamp, level: "error", text: `uncaught: ${(details.exception?.description ?? details.text ?? "").split("\n")[0].slice(0, 600)}`, where: details.url ? `${details.url}:${details.lineNumber + 1}` : frameWhere(details.stackTrace) });
      } else if (method === "Log.entryAdded" && ["error", "warning"].includes(params.entry.level))
        this.messages.push({ at: params.entry.timestamp, level: params.entry.level, text: params.entry.text.replace("net::ERR_PROXY_CONNECTION_FAILED", "blocked, not on this machine").slice(0, 600), where: params.entry.url ?? "" });
      else if (method === "Network.requestWillBeSent") { this.inflight.set(params.requestId, params.request.url); this.lastNetwork = Date.now(); }
      else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
        // A failed subresource also arrives as a Log entry, which is the one reported.
        this.inflight.delete(params.requestId); this.lastNetwork = Date.now();
      } else if (method === "Network.responseReceived" && params.type === "Document" && params.frameId === this.mainFrame)
        this.mainResponse = { status: params.response.status, url: params.response.url };
      else if (method === "Page.loadEventFired") this.loaded = true;
    });
  }
  send(method, params = {}, timeout) { return this.cdp.send(method, params, this.sessionId, timeout); }
  /** Chrome windows are at least 500 px wide; a narrower page is emulated, which lasts only while this command is attached. */
  async narrow(viewport) {
    await this.send("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    await sleep(100);
  }
  async enable() {
    // Runtime.enable and Log.enable replay what the page logged before this command attached.
    await Promise.all([this.send("Page.enable"), this.send("Runtime.enable"), this.send("Log.enable"), this.send("Network.enable")]);
    const { frameTree } = await this.send("Page.getFrameTree");
    this.mainFrame = frameTree.frame.id;
    await sleep(60);
  }
  async evaluate(expression, { awaitPromise = true, timeout } = {}) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true }, timeout);
    if (result.exceptionDetails) throw new Error(`page script failed: ${(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text).split("\n")[0]}`);
    return result.result.value;
  }
  async call(fn, ...args) {
    return this.evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
  }
  /** Network quiet for 500 ms (or 8 s at most), then two frames. */
  async settle(max = 8000) {
    const deadline = Date.now() + max;
    while (Date.now() < deadline && (this.inflight.size > 0 || Date.now() - this.lastNetwork < 500)) await sleep(100);
    await this.evaluate("new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)))", { timeout: 5000 }).catch(() => undefined);
  }
  async info() {
    return this.evaluate("({ url: location.href, title: document.title, width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight })").catch(() => ({}));
  }
  /** Errors and warnings seen so far on this page; `fresh` are the ones no earlier command reported. */
  consoleReport() {
    const seen = this.state.consoleSeen?.[this.targetId] ?? 0;
    const sorted = [...this.messages].sort((a, b) => a.at - b.at);
    const unique = sorted.filter((item, index) => index === 0 || item.text !== sorted[index - 1].text || item.at !== sorted[index - 1].at);
    return { all: unique, fresh: unique.filter(item => item.at > seen) };
  }
  async markConsoleSeen() {
    const latest = Math.max(0, ...this.messages.map(item => item.at));
    const state = await readState(this.paths);
    const consoleSeen = { ...(state.consoleSeen ?? {}), [this.targetId]: Math.max(latest, state.consoleSeen?.[this.targetId] ?? 0) };
    await writeState(this.paths, { ...state, consoleSeen, lastUsed: Date.now() });
  }
  close() { this.cdp.close(); }
}

function describeArg(arg) {
  if (arg.type === "string") return arg.value;
  if (arg.value !== undefined) return JSON.stringify(arg.value);
  return arg.description ?? arg.type;
}
function frameWhere(stack) {
  const frame = stack?.callFrames?.[0];
  return frame ? `${frame.url}:${frame.lineNumber + 1}` : "";
}

// ---------------------------------------------------------------------------------------------------------------------
// In-page helpers (serialised into the page; they cannot use anything from this file)

function pageResolve(target) {
  const visible = el => { const rect = el.getBoundingClientRect(); const style = getComputedStyle(el); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"; };
  const interactive = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[contenteditable=''],[contenteditable=true],[tabindex]:not([tabindex='-1'])";
  let matches;
  if (/^@\d+$/.test(target)) matches = [...document.querySelectorAll(`[data-seat-ref="${target.slice(1)}"]`)];
  else if (target.startsWith("text=")) {
    let wanted = target.slice(5), exact = false;
    if (/^".*"$/.test(wanted)) { wanted = wanted.slice(1, -1); exact = true; }
    const norm = value => value.replace(/\s+/g, " ").trim();
    const want = exact ? wanted : norm(wanted).toLowerCase();
    const hits = [...document.querySelectorAll("body *")].filter(el => visible(el) && (exact ? norm(el.innerText ?? "") === want : norm(el.innerText ?? "").toLowerCase().includes(want)));
    // The innermost elements that match, each lifted to its clickable ancestor if it has one.
    const innermost = hits.filter(el => !hits.some(other => other !== el && el.contains(other)));
    matches = [...new Set(innermost.map(el => el.closest(interactive) ?? el))];
  } else {
    try { matches = [...document.querySelectorAll(target)]; } catch { return { error: `not a valid selector: ${target}` }; }
  }
  const shown = matches.filter(visible);
  if (!shown.length) return { error: matches.length ? `${target} matches ${matches.length} element(s) but none is visible` : `nothing matches ${target}; run snapshot to see what is on the page` };
  if (shown.length > 1) return { error: `${target} matches ${shown.length} visible elements; use a snapshot ref (@N) or a narrower selector` };
  const el = shown[0];
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const rect = el.getBoundingClientRect();
  const label = (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("placeholder") || el.tagName).replace(/\s+/g, " ").trim().slice(0, 60);
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, left: rect.left + scrollX, top: rect.top + scrollY, width: rect.width, height: rect.height, label, tag: el.tagName.toLowerCase() };
}

function pageSnapshot(limit) {
  for (const el of document.querySelectorAll("[data-seat-ref]")) el.removeAttribute("data-seat-ref");
  const visible = el => { const rect = el.getBoundingClientRect(); const style = getComputedStyle(el); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"; };
  const text = value => (value ?? "").replace(/\s+/g, " ").trim();
  const nameOf = el => {
    const labelled = el.getAttribute("aria-labelledby");
    if (labelled) { const joined = labelled.split(/\s+/).map(id => document.getElementById(id)?.innerText ?? "").join(" "); if (text(joined)) return text(joined); }
    if (el.getAttribute("aria-label")) return text(el.getAttribute("aria-label"));
    if (el.id) { const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (label) return text(label.innerText); }
    const wrapping = el.closest("label"); if (wrapping && wrapping !== el) return text(wrapping.innerText);
    return text(el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || "");
  };
  const roleOf = el => {
    const role = el.getAttribute("role"); if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") { const type = (el.getAttribute("type") || "text").toLowerCase(); return { checkbox: "checkbox", radio: "radio", submit: "button", button: "button", range: "slider" }[type] ?? "textbox"; }
    if (/^h[1-6]$/.test(tag)) return `heading${tag[1]}`;
    if (el.isContentEditable) return "textbox";
    return tag;
  };
  const selector = "h1,h2,h3,a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=dialog],[role=alert],[role=status],[contenteditable=''],[contenteditable=true]";
  const lines = []; let ref = 0, hidden = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (!visible(el)) continue;
    if (lines.length >= limit) { hidden++; continue; }
    const role = roleOf(el); const rect = el.getBoundingClientRect();
    let line = "";
    if (/^heading/.test(role) || role === "alert" || role === "status" || role === "dialog") line = `${role} "${nameOf(el).slice(0, 100)}"`;
    else {
      el.setAttribute("data-seat-ref", String(++ref));
      line = `@${ref} ${role} "${nameOf(el).slice(0, 80)}"`;
      if (role === "link") { const href = el.getAttribute("href"); if (href && !href.startsWith("javascript:")) line += ` → ${href.slice(0, 80)}`; }
      if ("value" in el && role !== "button" && el.type !== "password" && el.value) line += ` value="${String(el.value).slice(0, 60)}"`;
      if (el.type === "password" && el.value) line += " value=(hidden)";
      if (el.checked) line += " checked";
      if (el.disabled || el.getAttribute("aria-disabled") === "true") line += " disabled";
      if (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current")) line += " current";
      if (el.getAttribute("aria-expanded")) line += ` expanded=${el.getAttribute("aria-expanded")}`;
    }
    if (rect.top > innerHeight) line += " (below the fold)";
    else if (rect.bottom < 0) line += " (above the view)";
    lines.push(line);
  }
  if (hidden) lines.push(`… ${hidden} more not listed`);
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------------
// Commands

const out = line => process.stdout.write(`${line}\n`);

function printConsoleSummary(session) {
  const { fresh } = session.consoleReport();
  const errors = fresh.filter(item => item.level === "error"), warnings = fresh.filter(item => item.level === "warning");
  if (!errors.length && !warnings.length) { out("console: no new errors"); return; }
  out(`console: ${errors.length} new error(s), ${warnings.length} new warning(s)`);
  for (const item of [...errors, ...warnings].slice(0, 5)) out(`  ${item.level}: ${item.text}${item.where ? `  (${item.where})` : ""}`);
  if (errors.length + warnings.length > 5) out("  … run `console` for all of them");
}

async function printPage(session, { status } = {}) {
  const info = await session.info();
  out(`page: ${info.title ? `"${info.title}" ` : ""}${info.url}${status ? `  (HTTP ${status})` : ""}`);
  out(`view: ${info.width}x${info.height}, scrolled ${info.scrollY} of ${info.pageHeight} px`);
}

async function navigate(session, url) {
  session.loaded = false; session.mainResponse = null;
  const result = await session.send("Page.navigate", { url });
  if (result.errorText) {
    const reason = /PROXY/.test(result.errorText) ? "blocked: that address is not on this machine" : result.errorText;
    throw new Error(`could not open ${url}: ${reason}`);
  }
  const deadline = Date.now() + 30_000;
  while (!session.loaded && Date.now() < deadline) await sleep(100);
  if (!session.loaded) out("note: the page had not finished loading after 30 s");
  await session.settle();
}

/** Some things are the app's own to do while attached to one. */
async function ownBrowserOnly(paths, why) {
  const { attached } = await readState(paths);
  if (attached) throw new UsageError(`attached to the app on port ${attached.port}: ${why}. \`close\` goes back to your own browser`);
}

async function cmdAttach(paths, { words }) {
  const port = Number(words[0]);
  if (!/^\d{1,5}$/.test(words[0] ?? "") || port < 1 || port > 65535) throw new UsageError("attach needs the number of a debugging port on this machine, for example: attach 9222");
  const app = await appOn(port);
  if (!app) throw new UsageError(`no app answers on debugging port ${port} of this machine`);
  if (!app.electron) throw new UsageError(`port ${port} is a browser, which could be the owner's own; attach only takes a desktop app`);
  const before = await readState(paths);
  await writeState(paths, { ...before, attached: { port, url: app.url }, target: null });
  const session = await PageSession.open(paths).catch(async error => { await writeState(paths, before); throw error; });
  try {
    out(`attached to the app on port ${port}; \`close\` lets go of it and leaves it running`);
    await printPage(session);
    printConsoleSummary(session); await session.markConsoleSeen();
  } finally { session.close(); }
}

async function cmdOpen(paths, { words }) {
  const raw = words[0];
  if (!raw) throw new UsageError("open needs an address, for example: open http://127.0.0.1:4318/");
  const check = localAddress(raw);
  if (!check.ok) throw new UsageError(check.reason);
  await ownBrowserOnly(paths, "it moves by its own controls, click them");
  const session = await PageSession.open(paths);
  try {
    if (session.started) out(`browser: started (profile ${paths.profile})`);
    await navigate(session, check.url.href);
    await printPage(session, { status: session.mainResponse?.status });
    printConsoleSummary(session); await session.markConsoleSeen();
    out("next: `shot` to see it, `snapshot` to list what you can click");
  } finally { session.close(); }
}

async function cmdShot(paths, { flags }) {
  const session = await PageSession.open(paths);
  try {
    await session.settle(3000);
    const info = await session.info();
    let clip;
    if (flags.el) {
      const box = await session.call(pageResolve, String(flags.el));
      if (box.error) throw new UsageError(box.error);
      clip = { x: box.left, y: box.top, width: Math.max(1, box.width), height: Math.max(1, box.height), scale: 1 };
    } else if (flags.full) {
      const metrics = await session.send("Page.getLayoutMetrics");
      const size = metrics.cssContentSize ?? metrics.contentSize;
      clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16000), scale: 1 };
    }
    const { data } = await session.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip, captureBeyondViewport: true } : {}) }, 60_000);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const file = flags.out ? resolve(String(flags.out)) : join(paths.shots, `${stamp}-${Math.random().toString(16).slice(2, 6)}.png`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(data, "base64"));
    const size = clip ? `${Math.round(clip.width)}x${Math.round(clip.height)}` : `${info.width}x${info.height}`;
    out(`screenshot: ${file}`);
    out(`shows: ${info.url} — ${flags.el ? `element ${flags.el}` : flags.full ? "whole page" : "visible part"}, ${size} px`);
    out("now look at it: open this file with your image viewing tool (Codex: view_image; Claude: Read). A screenshot you have not looked at is not evidence.");
  } finally { session.close(); }
}

async function cmdSnapshot(paths, { flags }) {
  const session = await PageSession.open(paths);
  try {
    await session.settle(3000);
    await printPage(session);
    const lines = await session.call(pageSnapshot, Number(flags.limit) > 0 ? Number(flags.limit) : 200);
    for (const line of lines) out(line);
    if (!lines.length) out("(no headings or controls visible)");
  } finally { session.close(); }
}

async function cmdText(paths, { words, flags }) {
  const session = await PageSession.open(paths);
  try {
    await session.settle(3000);
    const max = Number(flags.max) > 0 ? Number(flags.max) : 12000;
    const target = words[0];
    const text = target
      ? await session.call((selector) => { const el = selector.startsWith("@") ? document.querySelector(`[data-seat-ref="${selector.slice(1)}"]`) : document.querySelector(selector); return el ? el.innerText : null; }, target)
      : await session.evaluate("document.body ? document.body.innerText : ''");
    if (text === null) throw new UsageError(`nothing matches ${target}`);
    const clean = String(text).replace(/\n{3,}/g, "\n\n").trim();
    out(clean.slice(0, max));
    if (clean.length > max) out(`… ${clean.length - max} more characters; pass --max N or a selector`);
  } finally { session.close(); }
}

async function pointerClick(session, x, y) {
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function afterAction(session, before) {
  await sleep(150);
  await session.settle();
  const info = await session.info();
  if (info.url !== before.url) out(`navigated: ${info.url}`);
  await printPage(session);
  printConsoleSummary(session); await session.markConsoleSeen();
}

async function cmdClick(paths, { words }) {
  const target = words.join(" ");
  if (!target) throw new UsageError("click needs a target: @N from snapshot, text=…, or a CSS selector");
  const session = await PageSession.open(paths);
  try {
    const before = await session.info();
    const box = await session.call(pageResolve, target);
    if (box.error) throw new UsageError(box.error);
    await pointerClick(session, box.x, box.y);
    out(`clicked: ${box.tag} "${box.label}"`);
    await afterAction(session, before);
  } finally { session.close(); }
}

async function cmdType(paths, { words, flags }) {
  const [target, ...rest] = words;
  if (!target || !rest.length) throw new UsageError('type needs a target and the text: type @4 "hello"');
  const text = rest.join(" ");
  const session = await PageSession.open(paths);
  try {
    const before = await session.info();
    const box = await session.call(pageResolve, target);
    if (box.error) throw new UsageError(box.error);
    await pointerClick(session, box.x, box.y);
    if (!flags.append) {
      await session.evaluate("(() => { const el = document.activeElement; if (!el) return; if (typeof el.select === 'function') el.select(); else if (el.isContentEditable) document.execCommand('selectAll'); })()");
      if (text === "") await pressKey(session, parseKey("Backspace"));
    }
    if (text) await session.send("Input.insertText", { text });
    const value = await session.evaluate("(() => { const el = document.activeElement; if (!el) return null; if (el.type === 'password') return `(hidden, ${el.value.length} characters)`; return 'value' in el ? String(el.value).slice(0, 200) : (el.innerText ?? '').slice(0, 200); })()");
    out(`typed into ${box.tag} "${box.label}"; it now holds: ${value === null ? "(no focused field)" : JSON.stringify(value)}`);
    await afterAction(session, before);
  } finally { session.close(); }
}

async function pressKey(session, key) {
  const base = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode, modifiers: key.modifiers };
  await session.send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...base, ...(key.text ? { text: key.text, unmodifiedText: key.text } : {}) });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function cmdPress(paths, { words }) {
  const key = parseKey(words[0]);
  const session = await PageSession.open(paths);
  try {
    const before = await session.info();
    await pressKey(session, key);
    out(`pressed: ${words[0]}`);
    await afterAction(session, before);
  } finally { session.close(); }
}

async function cmdScroll(paths, { words }) {
  const where = words[0] ?? "down";
  const session = await PageSession.open(paths);
  try {
    if (where === "top" || where === "bottom") await session.evaluate(`scrollTo(0, ${where === "top" ? 0 : "document.documentElement.scrollHeight"})`);
    else if (where === "down" || where === "up") await session.evaluate(`scrollBy(0, ${where === "down" ? "" : "-"}Math.round(innerHeight * 0.8))`);
    else if (/^-?\d+$/.test(where)) await session.evaluate(`scrollBy(0, ${Number(where)})`);
    else { const box = await session.call(pageResolve, words.join(" ")); if (box.error) throw new UsageError(box.error); }
    await session.settle(2000);
    await printPage(session);
  } finally { session.close(); }
}

async function cmdWait(paths, { words, flags }) {
  const target = words.join(" ");
  if (!target) throw new UsageError("wait needs text=… or a CSS selector");
  const timeout = Number(flags.timeout) > 0 ? Number(flags.timeout) : 10_000;
  const session = await PageSession.open(paths);
  try {
    const deadline = Date.now() + timeout;
    for (;;) {
      const box = await session.call(pageResolve, target).catch(error => ({ error: error.message }));
      const present = !box.error || /matches \d+ visible elements/.test(box.error);
      if (present !== !!flags.gone) { out(`${flags.gone ? "gone" : "found"}: ${target}`); break; }
      if (Date.now() > deadline) throw new Error(`waited ${timeout} ms; ${target} is ${flags.gone ? "still there" : "not there"}`);
      await sleep(200);
    }
    await printPage(session);
  } finally { session.close(); }
}

async function cmdConsole(paths, { flags }) {
  const session = await PageSession.open(paths);
  try {
    const { all, fresh } = session.consoleReport();
    const list = flags.all ? all : all.filter(item => item.level === "error" || flags.warnings);
    await printPage(session);
    if (!all.length) out("console: nothing logged as an error or warning on this page");
    else {
      out(`console: ${all.filter(item => item.level === "error").length} error(s), ${all.filter(item => item.level === "warning").length} warning(s) on this page; ${fresh.length} not reported before`);
      for (const item of (flags.all ? all : list)) out(`  ${fresh.includes(item) ? "new " : ""}${item.level}: ${item.text}${item.where ? `  (${item.where})` : ""}`);
      if (!flags.all && all.some(item => item.level === "warning")) out("  (warnings hidden; pass --all)");
    }
    await session.markConsoleSeen();
  } finally { session.close(); }
}

async function cmdEval(paths, { words }) {
  const expression = words.join(" ");
  if (!expression) throw new UsageError("eval needs a JavaScript expression that runs in the page");
  const session = await PageSession.open(paths);
  try {
    const value = await session.evaluate(expression);
    const text = value === undefined ? "undefined" : JSON.stringify(value, null, 2);
    out(text.length > 20000 ? `${text.slice(0, 20000)}\n… truncated` : text);
  } finally { session.close(); }
}

/** Size the window so the page itself (not the window) is `viewport`; headless Chrome still reserves room for its toolbar. */
async function fitViewport(session, viewport) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { windowId, bounds } = await session.cdp.send("Browser.getWindowForTarget", { targetId: session.targetId });
    const inner = await session.evaluate("({ width: innerWidth, height: innerHeight })");
    if (inner.width === viewport.width && inner.height === viewport.height) return;
    await session.cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: viewport.width + (bounds.width - inner.width), height: viewport.height + (bounds.height - inner.height) } });
    await sleep(150);
  }
}

async function cmdViewport(paths, { words }) {
  const viewport = parseViewport(words[0]);
  await ownBrowserOnly(paths, "its window keeps its own size");
  const session = await PageSession.open(paths);
  try {
    if (viewport.width < MIN_WINDOW_WIDTH) { await fitViewport(session, { width: MIN_WINDOW_WIDTH, height: viewport.height }); await session.narrow(viewport); }
    else { await session.send("Emulation.clearDeviceMetricsOverride"); await sleep(150); await fitViewport(session, viewport); }
    await writeState(paths, { ...(await readState(paths)), viewport, lastUsed: Date.now() });
    await session.settle(2000);
    await printPage(session);
  } finally { session.close(); }
}

async function cmdLogin(paths, { words, flags }) {
  let token;
  if (flags["token-file"]) token = (await readFile(resolve(String(flags["token-file"])), "utf8")).trim();
  else if (flags["token-env"]) token = (process.env[String(flags["token-env"])] ?? "").trim();
  else throw new UsageError("login needs --token-file PATH (or --token-env NAME); the token is typed into the page and never printed");
  if (!token) throw new UsageError("the token is empty");
  const session = await PageSession.open(paths);
  try {
    // It has a sign-in of its own perhaps, and the token is not for it.
    if (session.attached && SHOWN_INSIDE.test(session.address)) throw new UsageError("this page is one the app shows inside, not the app's own; `tabs` lists them, `tabs N` goes to the app's own, then log in");
    if (words[0]) {
      const check = localAddress(words[0]);
      if (!check.ok) throw new UsageError(check.reason);
      if (!session.attached) await navigate(session, check.url.href);
      else {
        // An app asks for the address beside the token.
        const address = await session.call(pageResolve, "form:has(input[type=password]) input:not([type=password])");
        if (address.error) throw new UsageError("no address field beside a token field in this app; it may be signed in already");
        await pointerClick(session, address.x, address.y);
        await session.evaluate("document.activeElement && document.activeElement.select && document.activeElement.select()");
        await session.send("Input.insertText", { text: check.url.origin });
      }
    }
    const field = "input#token, input[type=password]";
    const deadline = Date.now() + 15_000;
    let box;
    while (!(box = await session.call(pageResolve, field)) || box.error) {
      if (Date.now() > deadline) throw new UsageError("no token field on this page; open the workbench address first, or it is already signed in");
      await sleep(200);
    }
    await pointerClick(session, box.x, box.y);
    await session.evaluate("document.activeElement && document.activeElement.select && document.activeElement.select()");
    await session.send("Input.insertText", { text: token });
    token = null;
    // From here on the token is handed over: what breaks off before the page has said what came of it leaves that unknown.
    const unknown = (error, seen = "") => { throw new UnsureError(`cannot tell whether it is signed in: ${seen}the page does not answer any more (${error.message})`); };
    await pressKey(session, parseKey("Enter")).catch(unknown);
    const until = Date.now() + 15_000;
    const there = () => session.evaluate(`(${pageResolve})(${JSON.stringify(field)})`, { timeout: 5000 });
    while (Date.now() < until) {
      const check = await there().catch(() => ({ error: "gone" }));
      if (check.error) break;
      await sleep(200);
    }
    await session.settle();
    // Asked again now that it is quiet: a page that says nothing has not signed anybody in, it or all of the app may be gone.
    let left = null, silent;
    for (let tries = 0; !left && tries < 3; tries += 1) left = await there().catch(async error => { silent = error; await sleep(300); return null; });
    if (!left) unknown(silent);
    if (!left.error) {
      const alert = await session.evaluate("[...document.querySelectorAll('[role=alert]')].map(el => el.innerText).join(' / ')").catch(error => unknown(error, "it was still on the sign-in page just before, and now "));
      throw new Error(`still on the sign-in page${alert ? `: ${alert}` : ""}`);
    }
    out(session.attached ? "signed in (the app keeps it)" : "signed in (the token stays only in this tab's memory: do not reload the page or open the address again, move by clicking)");
    await printPage(session);
    printConsoleSummary(session); await session.markConsoleSeen();
  } finally { session.close(); }
}

async function cmdTabs(paths, { words }) {
  const endpoint = await currentEndpoint(paths);
  if (!endpoint) { out("browser: not running"); return; }
  const cdp = await Cdp.connect(endpoint.url);
  try {
    const state = await readState(paths);
    const pages = (await cdp.send("Target.getTargets")).targetInfos.filter(target => target.type === "page");
    if (words[0] !== undefined) {
      const pick = pages[Number(words[0]) - 1];
      if (!pick) throw new UsageError(`no tab ${words[0]}; there are ${pages.length}`);
      await writeState(paths, { ...state, target: pick.targetId, lastUsed: Date.now() });
      out(`current tab: ${words[0]} ${pick.url}`);
      return;
    }
    pages.forEach((page, index) => out(`${page.targetId === state.target ? "*" : " "} ${index + 1} ${page.title ? `"${page.title.slice(0, 60)}" ` : ""}${page.url}`));
  } finally { cdp.close(); }
}

async function cmdStatus(paths) {
  const endpoint = await currentEndpoint(paths);
  const state = await readState(paths);
  out(`seat-browser ${VERSION}`);
  out(`profile: ${paths.profile}`);
  out(`screenshots: ${paths.shots}`);
  if (!endpoint) { out("browser: not running (the next command starts it)"); return; }
  if (endpoint.attached) { out(`attached: the app on port ${endpoint.port}; \`close\` lets go of it and leaves it running`); await cmdTabs(paths, { words: [] }); return; }
  out(`browser: running, pid ${state.pid ?? "?"}, closes after ${IDLE_MINUTES} idle minutes`);
  out(`viewport: ${(state.viewport ?? DEFAULT_VIEWPORT).width}x${(state.viewport ?? DEFAULT_VIEWPORT).height}`);
  await cmdTabs(paths, { words: [] });
}

async function cmdClose(paths) {
  const { attached, ...state } = await readState(paths);
  if (attached) {
    await writeState(paths, { ...state, target: null });
    out(`let go of the app on port ${attached.port}; it was not closed. Commands act on your own browser again`);
    return;
  }
  out((await closeBrowser(paths)) ? "browser: closed (profile kept)" : "browser: was not running");
}

async function cmdReset(paths) {
  await closeBrowser(paths).catch(() => undefined);
  await rm(paths.profile, { recursive: true, force: true });
  await writeState(paths, { viewport: (await readState(paths)).viewport ?? DEFAULT_VIEWPORT });
  out("browser: closed and profile cleared (cookies, storage and sign-ins are gone; screenshots kept)");
}

const GUIDE = `[seat-browser] guide v${VERSION}

seat-browser is your own headless browser for the local pages of the app you are working on. It has its own profile
in this workspace (never the owner's browser), keeps running between commands, and only opens addresses on this
machine (127.0.0.1, localhost, [::1], file:). Run every command as

  node <this skill's directory>/seat-browser.mjs <command> [arguments]

## The loop

1. open http://127.0.0.1:<port>/<path>     load a page; prints title, HTTP status and new console errors
2. shot                                    save a PNG of what is visible and print its path
3. LOOK AT THE PNG with your image tool    Codex: view_image <path>. Claude: Read <path>.
4. snapshot                                list headings and controls, each control with a ref like @7
5. click @7 | type @3 "text" | press Enter act like a person; each prints what changed and new console errors
6. shot again, look again, compare with the target picture or the task, fix the code, repeat

A screenshot path is not evidence until you have looked at the picture. Describe what you saw in your own words
(layout, text, colours, what is cut off or overlapping) and say which file it was.

## Commands

open URL                    navigate the current tab
shot [--full] [--el T] [--out FILE]
                            visible part, whole page, or one element; PNG under .local/seat-browser/shots/
snapshot [--limit N]        headings, alerts and controls with refs (@N); refs change after every snapshot
text [T] [--max N]          visible text of the page or of one element
click T                     real mouse click at the centre of T
type T TEXT [--append]      click T, replace its content with TEXT (or add to it)
press KEY                   Enter, Tab, Escape, Backspace, ArrowDown, Shift+Tab, Meta+a …
scroll down|up|top|bottom|PIXELS|T
wait T [--gone] [--timeout MS]
console [--all]             errors (and with --all warnings) on this page; failed requests and uncaught exceptions included
eval JS                     run a JavaScript expression in the page and print the result as JSON (for checking state)
viewport WxH                window size, default 1440x900; 390x844 for a phone-sized check
login [URL] --token-file PATH
                            sign in to an evoLoop workbench with a token from a file; the token is typed into the page,
                            never printed. Your scoped CLI's directory holds its .token. Never reload or re-open the
                            workbench address after signing in: the sign-in lives only in the tab's memory. Move by clicking.
tabs [N]                    list tabs, or make tab N current (a link that opens a new tab shows up here)
status                      profile, screenshot folder, whether the browser runs
attach PORT                 act on a desktop app that is already open with this debugging port, instead of your own browser.
                            Everything else works the same; the app is never started or closed from here, and \`open\` and
                            \`viewport\` are refused. A web page the app shows inside is a tab of its own: \`tabs\` lists it,
                            and a screenshot of the app's page leaves its place empty. login URL --token-file PATH fills in
                            the app's address and token. \`close\` lets go of the app and leaves it running.
close                       stop the browser, keep the profile (attached to an app: only let go of it)
reset                       stop the browser and clear the profile

T (a target) is one of: @N from the last snapshot; text=Save (contains, any case) or text="Save" (exact);
or a CSS selector. A target must match exactly one visible element.

## Rules

- Only local addresses open. An outside address is refused, and requests a page makes to the outside fail
  (not those of an app you attached to: it is not started here).
  Do not try to get around this; if a task needs an outside site, say so in your report.
- One tab is current; commands act on it. The browser stops after ${IDLE_MINUTES} idle minutes; the next command starts it again
  (a fresh tab: sign in again).
- Prefer snapshot refs and text= targets over coordinates and long CSS paths.
- Run commands one after another, not in parallel.
- Screenshots stay in this workspace's .local/seat-browser/shots/ (ignored by git). Copy the ones you cite as evidence
  to where the task's evidence goes.

[seat-browser] end of guide`;

const COMMANDS = { open: cmdOpen, attach: cmdAttach, shot: cmdShot, screenshot: cmdShot, snapshot: cmdSnapshot, text: cmdText, click: cmdClick, type: cmdType,
  press: cmdPress, scroll: cmdScroll, wait: cmdWait, console: cmdConsole, eval: cmdEval, viewport: cmdViewport, login: cmdLogin,
  tabs: cmdTabs, status: cmdStatus, close: cmdClose, reset: cmdReset };

export async function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  if (command === "__watchdog") return watchdog(rest[0], rest[1]);
  if (!command || command === "guide" || command === "help" || command === "--help") { out(GUIDE); return; }
  if (command === "version" || command === "--version") { out(VERSION); return; }
  const handler = COMMANDS[command];
  if (!handler) throw new UsageError(`unknown command ${command}; run \`guide\``);
  if (typeof WebSocket !== "function") throw new UsageError("seat-browser needs Node 22 or newer (global WebSocket)");
  const paths = statePaths();
  await handler(paths, parseArgs(rest));
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  main().then(() => process.exit(0), error => {
    process.stderr.write(`error: ${error.message}\n`);
    if (!(error instanceof UsageError || error instanceof UnsureError)) process.stderr.write("hint: `status` shows whether the browser runs; `close` then retry if it is stuck\n");
    process.exit(1);
  });
}

export { GUIDE };

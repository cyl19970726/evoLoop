// The seat browser skill's CLI (.agents/skills/seat-browser/seat-browser.mjs): the fences that keep a seat on local pages and
// off the owner's browser profile, argument parsing, and one real round in a headless Chrome when this machine has one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { appOn, chromeArgs, findChrome, isOurChrome, localAddress, loopbackHost, parseArgs, parseKey, parseViewport, refuseOwnerProfile, startChrome, statePaths, GUIDE } from "../../.agents/skills/seat-browser/seat-browser.mjs";

const cli = resolve(fileURLToPath(import.meta.url), "../../../.agents/skills/seat-browser/seat-browser.mjs");
const run = promisify(execFile);

test("only loopback, file, data and about:blank addresses open", () => {
  for (const ok of ["http://127.0.0.1:4318/", "http://localhost:3000/x", "https://app.localhost/", "http://[::1]:8080/", "http://127.9.0.1/", "file:///tmp/a.html", "data:text/html,hi", "about:blank"])
    assert.equal(localAddress(ok).ok, true, ok);
  for (const bad of ["https://example.com/", "http://100.113.30.93:4318/", "http://192.168.1.2/", "http://localhost.evil.com/", "http://127.0.0.1.nip.io/", "ftp://127.0.0.1/", "javascript:alert(1)", "chrome://settings", "about:config", "127.0.0.1:4318"])
    assert.equal(localAddress(bad).ok, false, bad);
  assert.equal(loopbackHost("LOCALHOST"), true);
  assert.equal(loopbackHost("128.0.0.1"), false);
});

test("the browser itself sends every non-loopback request to a dead proxy", () => {
  const args = chromeArgs({ profile: "/x/profile" }, { width: 1440, height: 900 }, {});
  assert.ok(args.includes("--proxy-server=http://127.0.0.1:9"));
  assert.ok(args.includes("--user-data-dir=/x/profile"));
  assert.ok(args.includes("--headless=new"));
  // Chrome's implicit bypass also lets link-local addresses go direct; `<-loopback>` drops it and only loopback is named again.
  assert.deepEqual(args.filter(arg => arg.startsWith("--proxy-bypass-list")), ["--proxy-bypass-list=<-loopback>;localhost;*.localhost;127.0.0.1;[::1]"]);
  assert.ok(!args.includes("--no-sandbox"));
  assert.ok(chromeArgs({ profile: "/x" }, undefined, { SEAT_BROWSER_NO_SANDBOX: "1" }).includes("--no-sandbox"));
});

test("the owner's own browser profiles are refused", () => {
  const home = "/Users/someone";
  for (const dir of ["Library/Application Support/Google/Chrome/Default", "Library/Application Support/Google/Chrome", "Library/Application Support/Microsoft Edge/x", ".config/google-chrome/Profile 1"])
    assert.throws(() => refuseOwnerProfile(join(home, dir), home), /owner's own browser/);
  assert.equal(refuseOwnerProfile(join(home, "ws/dev-impl/.local/seat-browser/profile"), home), join(home, "ws/dev-impl/.local/seat-browser/profile"));
  assert.throws(() => statePaths({ SEAT_BROWSER_HOME: join(process.env.HOME ?? "/", "Library/Application Support/Google/Chrome") }), /owner's own browser/);
  // Any browser's folder, whatever its name, and macOS paths in another case.
  for (const dir of ["Library/Application Support/Arc/User Data", "library/application support/google/chrome", "Library/Containers/com.example/Data"])
    assert.throws(() => refuseOwnerProfile(join(home, dir), home), /owner's own browser/);
});

test("a link cannot lead the profile into the owner's browser", async () => {
  const home = await mkdtemp(join(tmpdir(), "seat-home-"));
  try {
    const chromeDir = join(home, "Library", "Application Support", "Google", "Chrome");
    await mkdir(chromeDir, { recursive: true });
    await mkdir(join(home, "ws"), { recursive: true });
    await symlink(chromeDir, join(home, "ws", "profile"));
    assert.throws(() => refuseOwnerProfile(join(home, "ws", "profile"), home), /is a link/);
    await symlink(join(home, "Library", "Application Support"), join(home, "ws", "apps"));
    assert.throws(() => refuseOwnerProfile(join(home, "ws", "apps", "Google", "Chrome", "Default"), home), /owner's own browser/);
    assert.throws(() => refuseOwnerProfile(join(home, "ws", "apps", "NotYet", "profile"), home), /owner's own browser/, "a folder not made yet is judged by where it would land");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a pid is signalled only while it is still this profile's Chrome", () => {
  const profile = "/w/.local/seat-browser/profile";
  const ps = command => () => command;
  assert.equal(isOurChrome(4242, profile, ps(`/Applications/Chrome --headless=new --user-data-dir=${profile} --remote-debugging-port=0`)), true);
  assert.equal(isOurChrome(4242, profile, ps("node apps/coordinator/dist/main.js")), false, "a reused pid belongs to someone else");
  assert.equal(isOurChrome(4242, profile, ps(`/Applications/Chrome --user-data-dir=/other/profile`)), false);
  assert.equal(isOurChrome(4242, profile, () => { throw new Error("no such process"); }), false);
  assert.equal(isOurChrome(1, profile, ps(`--user-data-dir=${profile}`)), false);
  assert.equal(isOurChrome(undefined, profile, ps(`--user-data-dir=${profile}`)), false);
});

test("each workspace gets its own profile under .local/seat-browser", async () => {
  const dir = await mkdtemp(join(tmpdir(), "seat-ws-"));
  try {
    const paths = statePaths({}, dir);
    assert.equal(paths.profile, join(dir, ".local", "seat-browser", "profile"));
    assert.equal(paths.shots, join(dir, ".local", "seat-browser", "shots"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("arguments, keys and viewports parse", () => {
  assert.deepEqual(parseArgs(["@4", "hello world", "--append"]), { words: ["@4", "hello world"], flags: { append: true } });
  assert.deepEqual(parseArgs(["--full", "--out", "a.png"]), { words: [], flags: { full: true, out: "a.png" } });
  assert.deepEqual(parseArgs(["--timeout=500", "text=Save"]), { words: ["text=Save"], flags: { timeout: "500" } });
  assert.deepEqual(parseArgs(["--", "--not-a-flag"]), { words: ["--not-a-flag"], flags: {} });
  assert.equal(parseKey("Enter").text, "\r");
  assert.equal(parseKey("Shift+Tab").modifiers, 8);
  assert.equal(parseKey("Meta+a").text, undefined);
  assert.throws(() => parseKey("Hyper+x"), /modifier/);
  assert.deepEqual(parseViewport("390x844"), { width: 390, height: 844 });
  assert.throws(() => parseViewport("100x100"), /between/);
  assert.throws(() => parseViewport("wide"), /WIDTHxHEIGHT/);
});

test("the guide names the image tool and ends with its marker", () => {
  assert.match(GUIDE, /view_image/);
  assert.match(GUIDE, /\[seat-browser\] end of guide$/);
});

test("a browser that does not start says how far it came, whether it still runs and what it printed last", { skip: process.platform === "win32" }, async () => {
  const home = await mkdtemp(join(tmpdir(), "seat-start-")), paths = statePaths({ SEAT_BROWSER_HOME: home }), pretend = join(home, "chrome");
  const start = async body => {
    await mkdir(paths.profile, { recursive: true }); await rm(join(paths.profile, "DevToolsActivePort"), { force: true });
    await writeFile(pretend, `#!/bin/sh\necho $$ > "${home}/pid"\n${body}\n`, { mode: 0o755 });
    return startChrome(pretend, paths, undefined, 1500).then(() => assert.fail("it started"), error => error.message);
  };
  const gone = async () => { const pid = Number(await readFile(join(home, "pid"), "utf8")); for (let i = 0; i < 40; i += 1) { try { process.kill(pid, 0); } catch { return true; } await new Promise(ok => setTimeout(ok, 50)); } return false; };
  try {
    const silent = await start(`for n in $(seq 1 40); do echo "line $n" >&2; done; exec sleep 30`);
    assert.match(silent, /did not start within 1\.5 s/); assert.match(silent, /never wrote down its debugging port/); assert.match(silent, /still running/);
    assert.match(silent, /line 40/); assert.doesNotMatch(silent, /line 5\b/, "only the last lines"); assert.equal(await gone(), true, "it is not left behind");
    const deaf = await start(`printf '1\\n/devtools/browser/x\\n' > "${paths.profile}/DevToolsActivePort"; exec sleep 30`);
    assert.match(deaf, /wrote down port 1, which did not answer/); assert.match(deaf, /printed nothing/); assert.doesNotMatch(deaf, /line 40/, "what an earlier start printed"); assert.equal(await gone(), true);
    const died = await start(`echo "cannot open display" >&2; exit 7`);
    assert.match(died, /exited while starting/); assert.match(died, /code 7/); assert.match(died, /cannot open display/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

let chrome = null;
try { chrome = findChrome(); } catch { chrome = null; }

test("a real round: open, snapshot, type, click, console, screenshot, refuse outside", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "seat-browser-"));
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(`<!doctype html><title>Seat test</title><h1>Hello seat</h1><label for="n">Name</label><input id="n">
        <button onclick="document.getElementById('out').textContent='Hi '+document.getElementById('n').value">Greet</button><p id="out"></p>
        <script>console.error('boom on load'); fetch('http://example.com/outside').catch(() => {});</script>`);
    } else { response.statusCode = 404; response.end(); }
  });
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env, SEAT_BROWSER_HOME: home, ...(process.platform === "linux" ? { SEAT_BROWSER_NO_SANDBOX: "1" } : {}) };
  const seat = async (...args) => (await run(process.execPath, [cli, ...args], { env, timeout: 60_000 })).stdout;
  try {
    const opened = await seat("open", url);
    assert.match(opened, /"Seat test"/);
    assert.match(opened, /HTTP 200/);
    assert.match(opened, /boom on load/);
    const snapshot = await seat("snapshot");
    assert.match(snapshot, /@1 textbox "Name"/);
    assert.match(snapshot, /@2 button "Greet"/);
    assert.match(await seat("type", "@1", "Ada"), /now holds: "Ada"/);
    assert.match(await seat("click", "text=Greet"), /clicked: button "Greet"/);
    assert.equal((await seat("text", "#out")).trim(), "Hi Ada");
    const consoleOut = await seat("console");
    assert.match(consoleOut, /boom on load/);
    assert.match(consoleOut, /blocked, not on this machine/, "a request to the outside fails inside the browser");
    const shot = await seat("shot");
    const file = /screenshot: (.+\.png)/.exec(shot)?.[1];
    assert.ok(file && file.startsWith(join(home, "shots")));
    const png = await readFile(file);
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.ok((await stat(join(home, "profile"))).isDirectory(), "the profile is the seat's own");
    await assert.rejects(seat("open", "https://example.com/"), /not on this machine/);
  } finally {
    await seat("close").catch(() => undefined);
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("attach takes only a port of this machine, and only a desktop app behind it", async () => {
  const home = await mkdtemp(join(tmpdir(), "seat-attach-"));
  let about = {};
  const server = createServer((request, response) => {
    if (about.elsewhere) { response.writeHead(302, { location: about.elsewhere }).end(); return; }
    response.setHeader("content-type", "application/json"); response.end(JSON.stringify(about));
  });
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address(), attach = async word => (await run(process.execPath, [cli, "attach", ...(word === undefined ? [] : [word])], { env: { ...process.env, SEAT_BROWSER_HOME: home }, timeout: 30_000 })).stdout;
  try {
    for (const bad of [undefined, "0", "65536", "9222x", "example.com:9222", "127.0.0.1:9222", "ws://example.com/devtools/browser/x", "1e3", "-1"]) await assert.rejects(attach(bad), /number of a debugging port on this machine/, String(bad));
    about = { "User-Agent": "Mozilla/5.0 Chrome/140.0 Safari/537.36", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/one` };
    await assert.rejects(attach(String(port)), /could be the owner's own/);
    about = { "User-Agent": "Mozilla/5.0 Chrome/140.0 Electron/45.0 Safari/537.36", webSocketDebuggerUrl: "ws://example.com:9222/devtools/browser/one" };
    assert.deepEqual(await appOn(port), { port, url: `ws://127.0.0.1:${port}/devtools/browser/one`, electron: true }, "the address it names is not followed, only this machine's port");
    about = { "User-Agent": "Electron/45.0", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/other` };
    assert.equal(await appOn(port), null);
    about = { elsewhere: "http://example.com/json/version" };
    assert.equal(await appOn(port), null, "sent elsewhere, it does not go");
    await assert.rejects(attach(String(port)), /no app answers/);
    await assert.rejects(stat(join(home, "state.json")), "nothing refused is remembered");
  } finally { server.close(); await rm(home, { recursive: true, force: true }); }
});

test("attached to an app that is open: the same commands act on it, and close leaves it running", { skip: chrome ? false : "no Chrome on this machine", timeout: 180_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "seat-app-")), env = { ...process.env, SEAT_BROWSER_HOME: join(home, "seat"), ...(process.platform === "linux" ? { SEAT_BROWSER_NO_SANDBOX: "1" } : {}) };
  const seat = async (...args) => (await run(process.execPath, [cli, ...args], { env, timeout: 60_000 })).stdout;
  // An app that falls over as soon as somebody signs in.
  const server = createServer((request, response) => { if (request.url.startsWith("/quit")) apps.at(-1).kill("SIGKILL"); if (request.url === "/quit-waited-for") return; response.setHeader("content-type", "text/html"); response.end("<!doctype html><title>Shown inside</title><form onsubmit=\"event.preventDefault(); document.title = 'took ' + this.b.value; this.remove()\"><input name=\"a\"><input name=\"b\" type=\"password\"></form>"); });
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  const inside = `http://127.0.0.1:${server.address().port}/`;
  await writeFile(join(home, "app.html"), `<!doctype html><title>The app</title><form onsubmit="event.preventDefault(); if (this.t.value === 'quit') { new Image().src = INSIDE + 'quit'; return; } this.remove(); document.getElementById('out').textContent = 'in at ' + this.a.value + ' with ' + this.t.value.length">
    <input name="a" value="https://before.example"><input name="t" type="password"><button>Go</button></form><p id="out"></p><script>const INSIDE = "INSIDE";
    // Nothing else is answered while the page waits, and it is never answered: the app is gone in the middle of what was asked of the page.
    const quitNow = () => { const asked = new XMLHttpRequest(); asked.open('GET', INSIDE + 'quit-waited-for', false); asked.send(); };
    document.querySelector('[type=password]').addEventListener('keydown', event => {
      if (event.target.value === 'quit at Enter') quitNow();
      // Gone when it is first looked for, there again after that; then the app quits when it is asked what the page says.
      if (event.target.value === 'quit when asked why') { event.preventDefault(); let looked = 0; const all = document.querySelectorAll.bind(document); document.querySelectorAll = what => { if (what === '[role=alert]') quitNow(); return looked++ ? all(what) : []; }; }
    }); console.error("said by the app")</script>`.replace('"INSIDE"', JSON.stringify(inside)));
  await writeFile(join(home, "token"), "a-token\n"); await writeFile(join(home, "quit"), "quit\n");
  // A Chrome that says it is an Electron app stands in for one. Each start has another id on its port.
  const apps = [], open = async (port, dir) => {
    const app = spawn(chrome, [...chromeArgs({ profile: join(home, dir) }, { width: 900, height: 700 }, env).filter(arg => arg !== "--remote-debugging-port=0" && arg !== "about:blank"), `--remote-debugging-port=${port}`, "--user-agent=Test Electron/45.0", inside], { stdio: "ignore" });
    apps.push(app);
    const file = join(home, dir, "DevToolsActivePort");
    for (let tries = 0; tries < 200; tries += 1) { const at = port || Number((await readFile(file, "utf8").catch(() => "")).split("\n")[0]); if (at && (await appOn(at))) { await fetch(`http://127.0.0.1:${at}/json/new?file://${join(home, "app.html")}`, { method: "PUT" }); return { app, port: at }; } await new Promise(ok => setTimeout(ok, 100)); }
    throw new Error("the app did not start");
  };
  const ended = app => new Promise(ok => { if (app.exitCode !== null || app.signalCode) ok(); else app.once("exit", ok); });
  try {
    const { app, port } = await open(0, "one");
    await seat("open", inside);
    const attached = await seat("attach", String(port));
    assert.match(attached, /"The app" file:/, "the app's own page, not the web page inside it"); assert.match(attached, /said by the app/);
    assert.match(attached, /view: 900x/, "its window keeps its size");
    for (const refused of [["open", inside], ["viewport", "390x844"]]) await assert.rejects(seat(...refused), /attached to the app/);
    // A web page the app shows inside has a sign-in of its own: the token is for the app, and goes nowhere else.
    const inTabs = await seat("tabs"), number = /(\d+)[^\n]*Shown inside/.exec(inTabs)[1], own = /(\d+)[^\n]*The app/.exec(inTabs)[1];
    await seat("tabs", number); await assert.rejects(seat("login", `${inside}some/page`, "--token-file", join(home, "token")), /not the app's own/); await assert.rejects(seat("login", "--token-file", join(home, "token")), /not the app's own/);
    assert.equal((await seat("eval", "document.title + '|' + document.forms[0].b.value")).includes("a-token"), false); assert.match(await seat("tabs", own), /app\.html/);
    const signedIn = await seat("login", `${inside}some/page`, "--token-file", join(home, "token"));
    assert.match(signedIn, /signed in/); assert.ok(!signedIn.includes("a-token"));
    assert.equal((await seat("text", "#out")).trim(), `in at ${new URL(inside).origin} with 7`);
    assert.match(await seat("console"), /said by the app/);
    const shot = /screenshot: (.+\.png)/.exec(await seat("shot"))?.[1]; assert.equal((await readFile(shot)).subarray(1, 4).toString(), "PNG");
    assert.match(await seat("tabs"), /Shown inside/); assert.match(await seat("status"), new RegExp(`attached: the app on port ${port}`));
    assert.match(await seat("close"), /not closed/);
    assert.equal(app.exitCode, null); assert.ok(await appOn(port), "still open");
    assert.match(await seat("status"), /browser: running, pid \d+/, "its own browser is what it was");
    assert.match(await seat("eval", "document.title"), /Shown inside/);

    await seat("attach", String(port)); app.kill("SIGKILL"); await ended(app);
    await assert.rejects(seat("shot"), /is gone; `close` goes back/);
    const other = await open(port, "two");
    await assert.rejects(seat("shot"), /another one answers there now/);
    await seat("close"); await seat("attach", String(other.port));
    // Nobody is told to close it and try again: that would hand the token over once more, or let go of an app that is signed in.
    const unsure = (still, when) => error => { assert.match(error.stderr, /^error: cannot tell whether it is signed in[^\n]*closed[^\n]*\n$/, when); assert.equal(error.stderr.includes("still on the sign-in page just before"), still, when); return true; };
    const before = Date.now(); await assert.rejects(seat("login", inside, "--token-file", join(home, "quit")), unsure(false)); await ended(other.app); assert.ok(Date.now() - before < 30_000, "waited for one that is gone");
    // It falls over in the middle of Enter itself, or of the last question: the token is handed over all the same.
    for (const when of ["quit at Enter", "quit when asked why"]) {
      const { app: falls, port: at } = await open(0, when.replaceAll(" ", "-")); await writeFile(join(home, "token"), when);
      await seat("close"); await seat("attach", String(at));
      await assert.rejects(seat("login", inside, "--token-file", join(home, "token")), unsure(when === "quit when asked why", when)); await ended(falls);
    }
    const third = await open(0, "three");
    await seat("reset"); assert.ok(await appOn(third.port), "reset ends its own browser only"); assert.match(await seat("status"), /not running/);
  } finally {
    await seat("close").catch(() => undefined); await seat("close").catch(() => undefined);
    for (const app of apps) { app.kill("SIGKILL"); await ended(app); }
    server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

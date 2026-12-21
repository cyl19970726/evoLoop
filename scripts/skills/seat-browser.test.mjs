// The seat browser skill's CLI (.agents/skills/seat-browser/seat-browser.mjs): the fences that keep a seat on local pages and
// off the owner's browser profile, argument parsing, and one real round in a headless Chrome when this machine has one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { chromeArgs, findChrome, isOurChrome, localAddress, loopbackHost, parseArgs, parseKey, parseViewport, refuseOwnerProfile, statePaths, GUIDE } from "../../.agents/skills/seat-browser/seat-browser.mjs";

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

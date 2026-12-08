// Built-app regression for the graphic components of the visual language (DEC-058, docs/frontend/components.md 图形组件), read from the
// component sample page (/ui) in a real browser, in the dark and the light palette:
// every figure has words for a screen reader; a chip's text reaches 4.5:1 on its own tint and a tile's icon 3:1, from the computed
// colours; a tile takes the duty colour of the palette in use; a step's dot sits above the connectors; the status dot hangs at the
// avatar's lower right, a round dot in all three states told apart by colour; an agent's avatar is its duty's colour with the figure its
// duty names, Leader a square with the flag, an empty seat a dashed circle and the reader 你; the unlit parts of a figure and Leader's square
// avatar show on their surface (3:1). Motion: a figure grows from zero the first time it appears and never again, not when its row changes place and not
// when it is hidden and shown; when the data is read again it moves from its last reading to the new one in 300 to 500ms without
// going back to zero; only the running dot and the step in progress keep moving; and with 减少动态效果 on nothing moves at all. Type: Latin text is set in Barlow (three upright weights, and an
// italic file fetched once emphasis is on the page) and numbers in the narrow numeric face (two weights), Chinese stays in the system face, every file comes from
// the workbench's own origin, and the page asks no other host for anything.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_GRAPHICS_SCREENSHOT_DIR keeps screenshots of each section.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const shots = process.env.EVOLOOP_GRAPHICS_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const tokens = readFileSync(resolve(import.meta.dirname, "../../../packages/ui/src/tokens.css"), "utf8");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

const darkAt = tokens.indexOf(':root[data-theme="dark"]');
const token = (mode: "light" | "dark", name: string) => (mode === "light" ? tokens.slice(0, darkAt) : tokens.slice(darkAt)).match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))![1]!.toLowerCase();
const sections = ["图标", "标签与图标块", "数量", "进度与时间", "头像与标志"];
const growing = ["figure-grow-x", "figure-grow-y", "figure-arc", "figure-pop"];

// Runs in the page, as a string: the page cannot see helpers the test runner's transform adds to named functions.
const pageHelpers = `
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = css => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = "#000"; paint.fillStyle = css; paint.fillRect(0, 0, 1, 1); const d = paint.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const hex = css => "#" + rgb(css).slice(0, 3).map(v => v.toString(16).padStart(2, "0")).join("");
  const lum = css => { const c = rgb(css).slice(0, 3).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const inSection = title => [...document.querySelectorAll("section")].find(section => section.querySelector("h2")?.textContent === title);
`;

test("the graphic components on the sample page: named, readable in both palettes, moving to the new reading on a re-read and still under reduced motion", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  if (shots) mkdirSync(shots, { recursive: true });

  for (const mode of ["dark", "light"] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: shots ? 2 : 1, locale: "zh-CN" });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    const requested: string[] = []; page.on("request", (request: { url(): string }) => requested.push(request.url()));
    await page.goto(`${fixture.base}/ui`);
    await page.getByRole("tab", { name: mode === "light" ? "浅色" : "深色" }).click();
    for (const title of sections) await page.getByRole("heading", { name: title, exact: true }).waitFor();
    // The first growth has finished (it does not loop): no figure animation is running any more.
    const settled = () => page.waitForFunction(`document.getAnimations().every(a => a.playState !== "running" || !(${JSON.stringify(growing)}.includes(a.animationName) || ["width", "height", "stroke-dasharray"].includes(a.transitionProperty)))`, undefined, { timeout: 10_000 });
    await settled();

    // 1. Words for every figure, and no icon that is neither named nor hidden.
    const names: { figures: Record<string, number>; unnamed: string[]; icons: number; looseIcons: number } = await page.evaluate(`(() => { ${pageHelpers}
      const figures = {}, unnamed = [];
      for (const el of document.querySelectorAll("[data-figure]")) {
        const kind = el.getAttribute("data-figure"); figures[kind] = (figures[kind] ?? 0) + 1;
        const named = el.getAttribute("role") === "img" ? el : el.querySelector("[role=img]") ?? el;
        if (!(named.getAttribute("aria-label") ?? "").trim() && !["OL"].includes(el.tagName)) unnamed.push(kind);
      }
      for (const el of document.querySelectorAll("[role=img]")) if (!(el.getAttribute("aria-label") ?? "").trim()) unnamed.push(el.outerHTML.slice(0, 80));
      const icons = [...document.querySelectorAll("svg[data-icon]")];
      return { figures, unnamed, icons: icons.length, looseIcons: icons.filter(svg => svg.getAttribute("aria-hidden") !== "true" && !svg.getAttribute("aria-label")).length };
    })()`);
    assert.deepEqual(names.unnamed, [], `${mode}: every figure has a label`);
    for (const kind of ["ring", "meter", "day-bars", "stacked-bar", "unit-grid", "steps", "time-axis", "timeline", "waypoints"]) assert.ok((names.figures[kind] ?? 0) > 0, `${mode}: the sample page shows a ${kind}`);
    assert.ok(names.icons >= 50, `${mode}: the icon set is on the page (${names.icons})`);
    assert.equal(names.looseIcons, 0, `${mode}: an icon is either named or hidden from screen readers`);

    // 1b. Latin text is set in Barlow and numbers in the narrow numeric face, every weight loaded from this origin; Chinese stays in the system face; nothing is fetched from anywhere else.
    const type: { faces: string[]; latin: string[]; ring: string; ringWidth: number; systemWidth: number; body: string; latinWidth: number; latinSystemWidth: number; chineseWidth: number; chineseSystemWidth: number } = await page.evaluate(`(async () => { await document.fonts.ready;
      const ring = document.querySelector('[data-figure="ring"] span');
      const system = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
      const measure = (family, text = "0123456789", weight = 600, size = getComputedStyle(ring).fontSize) => { const probe = document.createElement("span"); probe.textContent = text; probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
        probe.style.fontWeight = weight; probe.style.fontFamily = family; probe.style.fontSize = size; document.body.append(probe); const width = probe.getBoundingClientRect().width; probe.remove(); return width; };
      const statuses = name => [...document.fonts].filter(face => face.family.replaceAll('"', "") === name && face.style === "normal").map(face => face.weight + ":" + face.status).sort();
      const body = getComputedStyle(document.body).fontFamily;
      return { faces: statuses("Barlow Semi Condensed"), latin: statuses("Barlow"),
        ring: getComputedStyle(ring).fontFamily, ringWidth: measure(getComputedStyle(ring).fontFamily), systemWidth: measure("-apple-system, BlinkMacSystemFont, sans-serif"),
        body, latinWidth: measure(body, "evoLoop Session CI/CD 0123456789", 400, "14px"), latinSystemWidth: measure(system, "evoLoop Session CI/CD 0123456789", 400, "14px"),
        chineseWidth: measure(body, "今天等你处理的任务", 400, "14px"), chineseSystemWidth: measure(system, "今天等你处理的任务", 400, "14px") };
    })()`);
    assert.deepEqual(type.faces, ["500:loaded", "600:loaded"], `${mode}: both weights of the numeric face are loaded`);
    assert.match(type.ring, /^"?Barlow Semi Condensed/, `${mode}: the ring's reading is set in the numeric face`);
    assert.ok(type.ringWidth < type.systemWidth * 0.95, `${mode}: its digits are narrower than the system face's (${type.ringWidth.toFixed(1)} against ${type.systemWidth.toFixed(1)})`);
    assert.deepEqual(type.latin, ["400:loaded", "500:loaded", "600:loaded"], `${mode}: the three weights of the Latin face are loaded`);
    assert.match(type.body, /^"?Barlow"?, -apple-system/, `${mode}: the page's text is set in Barlow first, then the system face`);
    assert.ok(Math.abs(type.latinWidth - type.latinSystemWidth) > 2, `${mode}: Latin text is drawn in Barlow, not the system face (${type.latinWidth.toFixed(1)} against ${type.latinSystemWidth.toFixed(1)})`);
    assert.equal(type.chineseWidth, type.chineseSystemWidth, `${mode}: Chinese text falls through to the system face`);
    const fonts = requested.filter(url => /\.woff2(\?|$)/.test(url));
    assert.equal(fonts.length, 5, `${mode}: five font files are requested, three of the Latin face and two of the numeric one`);
    // English emphasis has an italic file of its own (the page never synthesises a slant); it is fetched once such text is on the page.
    const slanted: { faces: string[]; style: string } = await page.evaluate(`(async () => {
      const probe = document.createElement("em"); probe.textContent = "Session"; probe.style.cssText = "position:absolute;visibility:hidden"; document.body.append(probe);
      probe.getBoundingClientRect(); await document.fonts.ready;
      const faces = [...document.fonts].filter(face => face.family.replaceAll('"', "") === "Barlow" && face.style === "italic").map(face => face.weight + ":" + face.status).sort();
      const style = getComputedStyle(probe).fontStyle; probe.remove(); return { faces, style };
    })()`);
    assert.equal(slanted.style, "italic", `${mode}: emphasis is italic`);
    // Two italic weights are declared; the one the probe uses is loaded. Whether the other is fetched depends on what else the page shows
    // (bold emphasis would fetch 600), so it is not pinned; what is pinned is that only the italic weights in use are fetched (inventory B34).
    assert.deepEqual(slanted.faces.map(face => face.split(":")[0]), ["400", "600"], `${mode}: Barlow italic in 400 and 600`);
    assert.ok(slanted.faces.includes("400:loaded"), `${mode}: emphasised Latin text is drawn from the italic file`);
    const italicFiles = requested.filter(url => /italic[^/]*\.woff2(\?|$)/.test(url)).length;
    assert.equal(italicFiles, slanted.faces.filter(face => face.endsWith(":loaded")).length, `${mode}: only the italic weights in use are fetched`);
    assert.equal(requested.filter(url => /\.woff2(\?|$)/.test(url)).length, 5 + italicFiles, `${mode}: the italic files come after the five upright ones`);
    const elsewhere = requested.filter(url => !url.startsWith(fixture.base) && !/^(data|blob):/.test(url));
    assert.deepEqual(elsewhere, [], `${mode}: every request, the fonts included, goes to the workbench's own origin`);

    // 2. Colour, from what the browser computed: chips, icon tiles, and the duty colour of this palette.
    const colours: { chips: { text: string; ratio: number }[]; tiles: { tone: string; ratio: number }[]; teal: string; overdue: string; stripes: boolean } = await page.evaluate(`(() => { ${pageHelpers}
      const chips = [...document.querySelectorAll(".tone-chip")].map(el => { const s = getComputedStyle(el); return { text: el.textContent, ratio: contrast(s.color, s.backgroundColor) }; });
      const tiles = [...document.querySelectorAll(".tone-tile")].map(el => { const s = getComputedStyle(el); return { tone: el.getAttribute("data-tone"), ratio: contrast(s.color, s.backgroundColor) }; });
      const overdue = document.querySelector(".overdue-chip");
      return { chips, tiles, teal: hex(getComputedStyle(document.querySelector('.tone-tile[data-tone="teal"]')).color),
        overdue: overdue.textContent, stripes: getComputedStyle(overdue).backgroundImage.startsWith("repeating-linear-gradient") };
    })()`);
    assert.ok(colours.chips.length >= 18, `${mode}: chips on the page (${colours.chips.length})`);
    for (const chip of colours.chips) assert.ok(chip.ratio >= 4.5, `${mode} chip “${chip.text}”: ${chip.ratio.toFixed(2)} ≥ 4.5`);
    assert.ok(colours.tiles.length >= 15, `${mode}: icon tiles on the page (${colours.tiles.length})`);
    for (const tile of colours.tiles) assert.ok(tile.ratio >= 3, `${mode} ${tile.tone} tile: icon ${tile.ratio.toFixed(2)} ≥ 3 on its tint`);
    assert.equal(colours.teal, token(mode, "role-teal"), `${mode}: a teal tile's icon is --role-teal of this palette`);
    assert.ok(colours.stripes, `${mode}: “${colours.overdue}” is drawn as stripes`);

    // 2b. What is not lit still shows: the other days' columns, the squares not reached and the dashed ring of no reading reach 3:1 on the
    // surface they are on, and so does the ground of Leader's square avatar. Read from the computed colours.
    const quiet: { part: string; ratio: number }[] = await page.evaluate(`(() => { ${pageHelpers}
      const behind = el => { for (let node = el.parentElement; node; node = node.parentElement) { const bg = getComputedStyle(node).backgroundColor; if (rgb(bg)[3] > 0.99) return bg; } return "#fff"; };
      const out = [];
      const column = document.querySelector('[data-figure="day-bars"] span:not([data-now]):not([data-no-reading])');
      out.push({ part: "a column that is not today", ratio: contrast(getComputedStyle(column).backgroundColor, behind(column)) });
      const gap = document.querySelector('[data-figure="day-bars"] [data-no-reading]');
      out.push({ part: "a day without a reading", ratio: contrast(getComputedStyle(gap).borderTopColor, behind(gap)) });
      const unlit = document.querySelector('[data-figure="unit-grid"] span:not([data-lit])');
      out.push({ part: "a square not reached", ratio: contrast(getComputedStyle(unlit).backgroundColor, behind(unlit)) });
      const ring = [...document.querySelectorAll('[data-figure="ring"]')].find(el => !el.querySelector(".figure-move-arc")).querySelector("circle");
      out.push({ part: "the dashed ring of no reading", ratio: contrast(getComputedStyle(ring).stroke, behind(ring.closest("[data-figure]"))) });
      const dashed = document.querySelector('[data-figure="meter"].border-dashed');
      out.push({ part: "the dashed bar of no reading", ratio: contrast(getComputedStyle(dashed).borderTopColor, behind(dashed)) });
      const gapInBar = document.querySelector('[data-figure="stacked-bar"] [data-missing]');
      out.push({ part: "the dashed gap of a stacked bar with a part unread", ratio: contrast(getComputedStyle(gapInBar).borderTopColor, getComputedStyle(gapInBar).backgroundColor) });
      const unreadBar = document.querySelector('[data-figure="stacked-bar"] [data-unread]');
      out.push({ part: "the dashed bar of a stacked bar wholly unread", ratio: contrast(getComputedStyle(unreadBar).borderTopColor, behind(unreadBar)) });
      const unreadAxis = document.querySelector('[data-figure="time-axis"][data-unread]');
      out.push({ part: "the dashed line of a time axis without a span", ratio: contrast(getComputedStyle(unreadAxis.firstElementChild).borderTopColor, behind(unreadAxis)) });
      for (const avatar of document.querySelectorAll('[data-avatar="agent"][data-tone="ink"][data-shape="square"]')) {
        out.push({ part: "Leader's square avatar", ratio: contrast(getComputedStyle(avatar).backgroundColor, behind(avatar)) });
      }
      return out;
    })()`);
    assert.ok(quiet.length >= 10, `${mode}: the quiet parts were found (${quiet.length})`);
    for (const item of quiet) assert.ok(item.ratio >= 3, `${mode} ${item.part}: ${item.ratio.toFixed(2)} ≥ 3 on its surface`);
    const inkGround: string = await page.evaluate(`(() => { ${pageHelpers} return hex(getComputedStyle(document.querySelector('[data-avatar="agent"][data-tone="ink"][data-shape="square"]')).backgroundColor); })()`);
    assert.equal(inkGround, token(mode, "avatar-ink"), `${mode}: Leader's ground is --avatar-ink of this palette`);

    // 2c. Identity as the canvas draws it: an agent is its duty's colour as a solid ground with the figure its duty names, in the dark on-role
    // colour; Leader is a rounded square with the flag; an empty seat is a dashed circle; the reader is 你 on the text colour.
    const identity: { agents: { tone: string; ground: string; glyph: string; figure: string; ink: string; size: number; radius: string; shape: string }[]; seats: { style: string; radius: string; ground: string; figure: string | null }[]; me: string[] } = await page.evaluate(`(() => { ${pageHelpers}
      const agents = [...document.querySelectorAll('[data-avatar="agent"]')].map(el => { const s = getComputedStyle(el), svg = el.querySelector("svg[data-icon]");
        return { tone: el.getAttribute("data-tone") ?? "", ground: hex(s.backgroundColor), glyph: el.getAttribute("data-glyph"), figure: svg?.getAttribute("data-icon") ?? "",
          ink: hex(getComputedStyle(svg).stroke === "none" ? s.color : getComputedStyle(svg).stroke), size: el.getBoundingClientRect().width, radius: s.borderTopLeftRadius, shape: el.getAttribute("data-shape") }; });
      const seats = [...document.querySelectorAll('[data-avatar="seat"]')].map(el => { const s = getComputedStyle(el);
        return { style: s.borderTopStyle, radius: s.borderTopLeftRadius, ground: s.backgroundColor, figure: el.querySelector("svg")?.getAttribute("data-icon") ?? null }; });
      const me = [...document.querySelectorAll('[data-avatar="person"]')].map(el => el.textContent);
      return { agents, seats, me };
    })()`);
    const roleTones = ["blue", "sky", "violet", "rose", "amber", "orange", "teal", "green"];
    const toned = identity.agents.filter(agent => roleTones.includes(agent.tone));
    assert.ok(toned.length >= 10, `${mode}: agents in duty colours on the page (${toned.length})`);
    assert.ok(new Set(toned.map(agent => agent.tone)).size === 8, `${mode}: all eight duty colours are drawn`);
    const plain: Record<string, string> = { document: "file", "search-check": "search" };
    for (const agent of identity.agents) {
      if (agent.tone) assert.equal(agent.ground, token(mode, agent.tone === "ink" ? "avatar-ink" : `role-${agent.tone}`), `${mode}: a ${agent.tone} avatar's ground is that duty's colour of this palette`);
      else assert.equal(agent.ground, token(mode, "idle"), `${mode}: an avatar with no duty read is the idle grey`);
      assert.equal(agent.figure, agent.size < 22 ? plain[agent.glyph] ?? agent.glyph : agent.glyph, `${mode}: the figure is the one the duty names (${agent.glyph} at ${agent.size}px)`);
      assert.equal(agent.ink, token(mode, "on-role"), `${mode}: the figure is drawn in the dark on-role colour`);
      if (agent.shape === "circle") assert.ok(parseFloat(agent.radius) >= agent.size / 2, `${mode}: a business-layer avatar is round`);
    }
    const leaders = identity.agents.filter(agent => agent.glyph === "leader");
    assert.ok(leaders.length >= 3, `${mode}: Leader is on the page`);
    for (const leader of leaders) {
      assert.equal(leader.shape, "square", `${mode}: Leader sits on a square`); assert.equal(leader.tone, "ink");
      assert.ok(parseFloat(leader.radius) > 0 && parseFloat(leader.radius) <= 9 && parseFloat(leader.radius) < leader.size / 2, `${mode}: a rounded square, not a circle (${leader.radius} on ${leader.size}px)`);
    }
    assert.ok(identity.seats.length >= 4, `${mode}: empty seats on the page`);
    for (const seat of identity.seats) {
      assert.equal(seat.style, "dashed", `${mode}: an empty seat is dashed`);
      assert.ok(parseFloat(seat.radius) >= 14, `${mode}: and round (${seat.radius})`);
      assert.equal(seat.ground, "rgba(0, 0, 0, 0)", `${mode}: with no ground of its own`);
    }
    assert.ok(identity.seats.some(seat => seat.figure === "replay") && identity.seats.some(seat => seat.figure === "message"), `${mode}: 复盘 and 需求 carry their figures`);
    assert.ok(identity.me.includes("你"), `${mode}: the reader is 你`);

    // 3. Shape: the step in progress is not crossed by a connector, and the status mark hangs at the avatar's lower right with a ring of the surface behind it.
    const shape: { dotOnTop: boolean[]; presence: { state: string; mark: string; right: number; bottom: number; size: number; avatar: number; centreX: number; centreY: number; sharp: boolean; ring: string; turned: boolean; hollow: boolean; colour: string }[] } = await page.evaluate(`(() => { ${pageHelpers}
      const dotOnTop = [...document.querySelectorAll('[data-figure="steps"] li')].map(li => { const dot = li.querySelector("span"); const box = dot.getBoundingClientRect();
        dot.scrollIntoView({ block: "center" }); const b = dot.getBoundingClientRect(); return document.elementFromPoint(b.left + b.width * 0.8, b.top + b.height / 2) === dot || dot.contains(document.elementFromPoint(b.left + b.width * 0.8, b.top + b.height / 2)); });
      const presence = [...document.querySelectorAll("[data-presence]")].map(dot => { const a = dot.parentElement.getBoundingClientRect(), d = dot.getBoundingClientRect();
        const s = getComputedStyle(dot);
        return { state: dot.getAttribute("data-presence"), mark: dot.getAttribute("data-mark"), right: d.right - a.right, bottom: d.bottom - a.bottom, size: d.width, avatar: a.width, ring: s.boxShadow,
          centreX: (d.left + d.right) / 2 - a.left, centreY: (d.top + d.bottom) / 2 - a.top, sharp: parseFloat(s.borderTopLeftRadius) === 0,
          turned: (s.rotate ?? "none") !== "none" || s.transform !== "none", hollow: parseFloat(s.borderTopWidth) >= 2 && hex(s.backgroundColor) !== hex(s.borderTopColor), colour: hex(s.backgroundColor) }; });
      return { dotOnTop, presence };
    })()`);
    assert.ok(shape.dotOnTop.length >= 16 && shape.dotOnTop.every(Boolean), `${mode}: every step's dot is above the connectors`);
    assert.ok(shape.presence.length >= 12, `${mode}: avatars with a status dot (${shape.presence.length})`);
    for (const dot of shape.presence) {
      // Whatever the avatar's size: the dot sits in its lower right corner, hangs a little over both edges, and is a small part of it.
      assert.ok(dot.centreX > dot.avatar * 0.6 && dot.centreY > dot.avatar * 0.6 && dot.centreX < dot.avatar && dot.centreY < dot.avatar, `${mode}: the ${dot.mark} is centred in the lower right corner of a ${dot.avatar}px avatar (${dot.centreX}, ${dot.centreY})`);
      assert.ok(dot.right > 0 && dot.bottom > 0 && dot.right < dot.size / 2 && dot.bottom < dot.size / 2, `${mode}: the ${dot.mark} hangs over the corner by less than half of itself (${dot.right}, ${dot.bottom})`);
      assert.ok(dot.size >= 6 && dot.size <= dot.avatar * 0.5, `${mode}: a ${dot.size}px ${dot.mark} on a ${dot.avatar}px avatar`);
      assert.match(dot.ring, /0px 0px 0px 2px/, `${mode}: the ${dot.mark} has a 2px ring of the surface behind`);
      // As the canvas draws it: the same filled round dot in every state, told apart by colour (and named in words with the avatar).
      assert.equal(dot.mark, "dot", `${mode}: ${dot.state} is a dot`);
      assert.ok(!dot.sharp && !dot.turned && !dot.hollow, `${mode}: ${dot.state} is round, upright and filled`);
      // The dark dots are the state colours; the light ones a darker step of each, so a dot is not its avatar's colour (tokens.css --presence-*).
      assert.equal(dot.colour, mode === "light" ? token(mode, `presence-${dot.state}`) : token(mode, { running: "running", waiting: "warning", idle: "idle" }[dot.state]!), `${mode}: ${dot.state} in its own colour`);
    }
    assert.deepEqual([...new Set(shape.presence.map(dot => dot.state))].sort(), ["idle", "running", "waiting"], `${mode}: all three states are on the page`);
    const flagged: { flagged: string[]; others: string[] } = await page.evaluate(`(() => { const radius = el => getComputedStyle(el.lastElementChild).borderTopLeftRadius;
      const marks = [...document.querySelector('[data-figure="time-axis"]').querySelectorAll('[data-mark="date"]')];
      return { flagged: marks.filter(el => el.hasAttribute("data-flagged")).map(radius), others: marks.filter(el => !el.hasAttribute("data-flagged")).map(radius) }; })()`);
    assert.equal(flagged.flagged.length, 1, `${mode}: one milestone nobody is working towards`);
    assert.ok([...flagged.flagged, ...flagged.others].every(radius => parseFloat(radius) > 100), `${mode}: every milestone, the one nobody works towards too, is a circle (${flagged.flagged}, ${flagged.others})`);

    // 4. Motion. Only two things keep moving; a figure grows from zero once; a re-read moves it from its last reading to the new one.
    const moving: { endless: string[]; pulse: number; spin: number } = await page.evaluate(`(() => {
      const scope = [...document.querySelectorAll("section")].filter(section => ${JSON.stringify(sections)}.includes(section.querySelector("h2")?.textContent));
      const endless = new Set(); let pulse = 0, spin = 0;
      for (const section of scope) for (const el of section.querySelectorAll("*")) {
        const s = getComputedStyle(el); if (s.animationName === "none" || s.animationIterationCount !== "infinite") continue;
        if (el.closest("[data-tone=progress]")) continue;   // StatusTag's own in-progress icon, older than these components
        endless.add(s.animationName); if (s.animationName === "live-pulse") pulse += 1; if (s.animationName === "step-spin") spin += 1;
      }
      return { endless: [...endless].sort(), pulse, spin };
    })()`);
    assert.deepEqual(moving.endless, ["live-pulse", "step-spin"], `${mode}: the running dot and the step in progress are the only motions that keep going`);
    assert.ok(moving.pulse >= 2 && moving.spin >= 3, `${mode}: both are on the page (${moving.pulse} dots, ${moving.spin} marks)`);

    // What is moving right now: growth from zero (a CSS animation) and movement to a new reading (a CSS transition), apart from the two endless ones.
    // Read in 数量 only: the rest of the sample page has older components with motion of their own (the loading skeleton, 正在核对).
    const inMotion = () => page.evaluate(`(() => document.getAnimations()
      .filter(a => a.playState === "running" && a.effect.target?.closest("section")?.querySelector("h2")?.textContent === "数量").map(a => a.animationName
        ? { kind: "animation", name: a.animationName, duration: a.effect.getComputedTiming().duration }
        : { kind: "transition", name: a.transitionProperty, duration: a.effect.getComputedTiming().duration }))()`) as Promise<{ kind: string; name: string; duration: number }[]>;
    const meter = () => page.evaluate(`(() => { const meter = inSectionOf("数量").querySelector('[data-figure="meter"]');
      return { ratio: meter.firstElementChild.getBoundingClientRect().width / meter.getBoundingClientRect().width, label: meter.getAttribute("aria-label") };
      function inSectionOf(title) { return [...document.querySelectorAll("section")].find(section => section.querySelector("h2")?.textContent === title); } })()`) as Promise<{ ratio: number; label: string }>;
    assert.deepEqual((await inMotion()).filter(item => growing.includes(item.name)), [], `${mode}: the first growth does not loop; it has finished`);
    // The first growth is over and its class is gone, so nothing is left for CSS to play again.
    const afterGrowth: { armed: number; rows: string[]; widths: number[] } = await page.evaluate(`(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      const section = [...document.querySelectorAll("section")].find(item => item.querySelector("h2")?.textContent === "数量");
      const rows = [...section.querySelectorAll("[data-row]")];
      return { armed: section.querySelectorAll(".figure-grow-x, .figure-grow-y, .figure-arc, .figure-pop").length, rows: rows.map(row => row.getAttribute("data-row")),
        widths: rows.map(row => row.querySelector('[data-figure="meter"]').firstElementChild.getBoundingClientRect().width) };
    })()`);
    assert.equal(afterGrowth.armed, 0, `${mode}: once grown, no figure in 数量 still carries a growth class`);
    // The rows change order (a keyed list: the nodes are moved, not made again), then the whole section is hidden and shown. Either
    // would make CSS replay a mount animation. No bar grows again, and each stays as wide as it was.
    const moved: { rows: string[]; widths: Record<string, number>; growing: string[]; afterHide: string[] } = await page.evaluate(`(async () => {
      const section = [...document.querySelectorAll("section")].find(item => item.querySelector("h2")?.textContent === "数量");
      const running = () => document.getAnimations().filter(a => a.playState === "running" && section.contains(a.effect.target) && ${JSON.stringify(growing)}.includes(a.animationName)).map(a => a.animationName);
      [...section.querySelectorAll("button")].find(button => button.textContent.includes("点击换序")).click();
      await new Promise(resolve => setTimeout(resolve, 0));
      const rows = [...section.querySelectorAll("[data-row]")];
      const growing = running();
      const widths = Object.fromEntries(rows.map(row => [row.getAttribute("data-row"), row.querySelector('[data-figure="meter"]').firstElementChild.getBoundingClientRect().width]));
      section.style.display = "none"; section.getBoundingClientRect(); section.style.display = ""; section.getBoundingClientRect();
      return { rows: rows.map(row => row.getAttribute("data-row")), widths, growing, afterHide: running() };
    })()`);
    assert.notDeepEqual(moved.rows, afterGrowth.rows, `${mode}: the rows did change order (${moved.rows})`);
    assert.deepEqual([...moved.rows].sort(), [...afterGrowth.rows].sort());
    assert.deepEqual(moved.growing, [], `${mode}: a row that changes place does not grow again from zero`);
    assert.deepEqual(moved.afterHide, [], `${mode}: nor does a figure hidden and shown again`);
    for (const [index, name] of afterGrowth.rows.entries()) assert.ok(Math.abs(moved.widths[name]! - afterGrowth.widths[index]!) < 0.5, `${mode}: ${name} is as wide as before the move`);

    const before = await meter();
    assert.equal(before.label, "用了今天上限的 43%");
    assert.ok(Math.abs(before.ratio - 0.43) < 0.01, `${mode}: the bar rests at its reading (${before.ratio.toFixed(3)})`);

    // A re-read with new values: every figure moves from where it was. Nothing restarts from zero. The click and the reading happen in
    // one step in the page, so the result does not depend on how fast this test gets back to it.
    const reread: { moved: { kind: string; name: string; duration: number }[]; frames: string[]; half: number; rows: string[]; travel: Record<string, number[]> } = await page.evaluate(`(async () => {
      const section = [...document.querySelectorAll("section")].find(item => item.querySelector("h2")?.textContent === "数量");
      [...section.querySelectorAll("button")].find(button => button.textContent.includes("重新读取")).click();
      await new Promise(resolve => setTimeout(resolve, 0));   // the page has drawn the new reading; the style read below starts the transitions
      const meter = section.querySelector('[data-figure="meter"]'), fill = meter.firstElementChild;
      const moved = document.getAnimations().filter(a => a.playState === "running" && section.contains(a.effect.target)).map(a => a.animationName
        ? { kind: "animation", name: a.animationName, duration: a.effect.getComputedTiming().duration }
        : { kind: "transition", name: a.transitionProperty, duration: a.effect.getComputedTiming().duration });
      // The bar's own transition: it starts at the last reading, not at zero, and half way it is in between.
      const move = fill.getAnimations().find(a => a.transitionProperty === "width");
      const frames = move ? move.effect.getKeyframes().map(frame => frame.width) : [];
      let half = NaN; if (move) { move.pause(); move.currentTime = 200; half = fill.getBoundingClientRect().width / meter.getBoundingClientRect().width; move.play(); }
      // The rows are sorted by usage, so this re-read also changes their order. Each row's bar: where its move starts and ends.
      const rows = [...section.querySelectorAll("[data-row]")];
      const travel = Object.fromEntries(rows.map(row => { const bar = row.querySelector('[data-figure="meter"]').firstElementChild.getAnimations().find(a => a.transitionProperty === "width");
        return [row.getAttribute("data-row"), bar ? bar.effect.getKeyframes().map(frame => parseFloat(frame.width)) : []]; }));
      return { moved, frames, half, rows: rows.map(row => row.getAttribute("data-row")), travel };
    })()`);
    // 文档与架构 and CI/CD 优化 change places and readings in this one update; Leader only changes its reading; 功能开发 stays the largest, at 100%.
    assert.notDeepEqual(reread.rows, moved.rows, `${mode}: this re-read changed the order of the rows as well (${reread.rows})`);
    for (const [name, from, to] of [["文档与架构", 74.42, 56.45], ["CI/CD 优化", 60.47, 65.32], ["Leader", 46.51, 37.1]] as const) {
      const [start, end] = reread.travel[name] ?? [];
      assert.ok(start !== undefined && end !== undefined && Math.abs(start - from) < 0.1 && Math.abs(end - to) < 0.1, `${mode}: ${name} moves from ${from}% to ${to}%, moved in the list or not (${reread.travel[name]})`);
    }
    assert.deepEqual(reread.travel["功能开发"], [], `${mode}: a bar whose reading did not change does not move`);
    const durations = Object.fromEntries(reread.moved.filter(item => item.kind === "transition" && ["width", "height", "stroke-dasharray"].includes(item.name)).map(item => [item.name, item.duration]));
    assert.deepEqual(durations, { width: 400, height: 300, "stroke-dasharray": 500 }, `${mode}: bars, columns and rings move to the new reading in 300 to 500ms`);
    assert.deepEqual(reread.moved.filter(item => ["figure-grow-x", "figure-grow-y", "figure-arc"].includes(item.name)), [], `${mode}: no bar, column or ring grows again from zero on a re-read`);
    assert.deepEqual(reread.frames, ["43%", "62%"], `${mode}: the bar moves from its last reading to the new one, without going back to zero`);
    assert.ok(reread.half > 0.44 && reread.half < 0.62, `${mode}: half way it is between the two (${reread.half.toFixed(3)})`);
    await settled();
    const after = await meter();
    assert.equal(after.label, "用了今天上限的 62%", `${mode}: the words follow the reading`);
    assert.ok(Math.abs(after.ratio - 0.62) < 0.01, `${mode}: and it stops at the new reading (${after.ratio.toFixed(3)})`);
    assert.deepEqual((await inMotion()).filter(item => !["live-pulse", "step-spin"].includes(item.name) && item.kind === "animation" || ["width", "height", "stroke-dasharray"].includes(item.name)), [], `${mode}: then every figure is still`);

    // A ring whose reading fell to zero keeps its arc, hidden; when the reading comes back the arc moves there from zero, as a bar does.
    const emptied: { empty: boolean; opacity: string } = await page.evaluate(`(() => { const arc = document.querySelector('[data-figure="ring"][aria-label^="今天的额度"] .figure-move-arc');
      return { empty: arc.hasAttribute("data-empty"), opacity: getComputedStyle(arc).opacity }; })()`);
    assert.deepEqual(emptied, { empty: true, opacity: "0" }, `${mode}: at zero the arc is in the tree and hidden`);
    const back: { frames: number[]; opacity: string; label: string } = await page.evaluate(`(async () => {
      const section = [...document.querySelectorAll("section")].find(item => item.querySelector("h2")?.textContent === "数量");
      [...section.querySelectorAll("button")].find(button => button.textContent.includes("重新读取")).click();
      await new Promise(resolve => setTimeout(resolve, 0));
      const ring = document.querySelector('[data-figure="ring"][aria-label^="今天的额度"]'), arc = ring.querySelector(".figure-move-arc");
      const move = arc.getAnimations().find(a => a.transitionProperty === "stroke-dasharray");
      return { frames: move ? move.effect.getKeyframes().map(frame => parseFloat(frame.strokeDasharray)) : [], opacity: getComputedStyle(arc).opacity, label: ring.getAttribute("aria-label") };
    })()`);
    assert.equal(back.label, "今天的额度用了 39%");
    assert.deepEqual(back.frames, [0, 39], `${mode}: back from zero the arc moves from 0 to 39, it does not appear at 39`);
    assert.equal(back.opacity, "1", `${mode}: and it is shown from the start of the move`);
    await settled();
    // The pictures: the first reading again (the re-read above), and the rows back in their fixed order.
    if (shots) { await page.getByRole("button", { name: /点击换序/ }).click(); await settled(); }
    if (shots) for (const [index, title] of sections.entries()) {
      await page.addStyleTag({ content: "header{position:static!important}" });
      const section = page.locator("section", { has: page.getByRole("heading", { name: title, exact: true }) });
      await section.scrollIntoViewIfNeeded(); await page.waitForTimeout(700);
      await section.screenshot({ path: `${shots}/${mode}-${index + 1}.png` });
    }

    // 5. 减少动态效果: nothing in these components animates, endlessly or once, and a re-read draws the new reading at once.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const still: string[] = await page.evaluate(`(() => [...document.querySelectorAll(".figure-grow-x, .figure-grow-y, .figure-arc, .figure-pop, .figure-move-x, .figure-move-y, .figure-move-arc, .live-pulse, .step-spin")]
      .filter(el => { const s = getComputedStyle(el); return s.animationName !== "none" || parseFloat(s.transitionDuration) > 0.001; }).map(el => el.className.toString().slice(0, 60)))()`);
    assert.deepEqual(still, [], `${mode}: with reduced motion no figure, dot or step mark has an animation or a transition`);
    const lastReading = await meter();
    await page.getByRole("button", { name: "重新读取" }).click();
    // The button pressed is in this section too; base.css cuts its own colour transition to 0.01ms, which is not movement.
    assert.deepEqual((await inMotion()).filter(item => item.duration > 1), [], `${mode}: a re-read under reduced motion starts no movement`);
    const rested = await meter();
    assert.notEqual(rested.label, lastReading.label, `${mode}: the reading did change`);
    const wanted = Number(rested.label.match(/(\d+)%/)![1]) / 100;
    assert.ok(Math.abs(rested.ratio - wanted) < 0.01, `${mode}: the bar is at the new reading straight away (${rested.ratio.toFixed(3)} for ${wanted})`);

    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await context.close();
  }
});

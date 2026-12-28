#!/usr/bin/env node
/**
 * Puts the built client into an application that opens with a double click: release/evoLoop Desktop.app, for this kind of Mac only.
 *   npm run package --workspace @evoloop/desktop
 * It is Electron's own application, renamed, with dist/ inside. Signed ad hoc, on this computer, for this computer: no certificate, nothing in the
 * system's trust changes, and each new package is a stranger to the keychain, which may ask the person again.
 * --measure keeps Node's --inspect usable, which the scripts that measure need, and writes release/measure/ instead. That one is not for daily use.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const at = path => fileURLToPath(new URL(`../${path}`, import.meta.url)), measure = process.argv.includes("--measure");
const run = (program, ...args) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const name = "evoLoop Desktop", id = "app.evoloop.desktop", { version } = JSON.parse(readFileSync(at("package.json"), "utf8"));
if (process.platform !== "darwin") throw new Error("a Mac application is packaged on a Mac");
if (!existsSync(at("dist/main.cjs"))) throw new Error("build it first: npm run build --workspace @evoloop/desktop");
const electron = join(fileURLToPath(import.meta.resolve("electron/package.json")), "../dist");
if (!existsSync(join(electron, "Electron.app"))) throw new Error("Electron itself is not here yet: it is fetched by `npm run start --workspace @evoloop/desktop`");

const out = at(measure ? "release/measure" : "release"), target = join(out, `${name}.app`), inside = path => join(target, "Contents", path);
rmSync(target, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
run("/bin/cp", "-Rc", join(electron, "Electron.app"), target);

const plist = (file, set, drop = []) => {
  for (const [key, value] of Object.entries(set)) run("/usr/bin/plutil", "-replace", key, typeof value === "string" ? "-string" : "-json", typeof value === "string" ? value : JSON.stringify(value), file);
  for (const key of drop) try { run("/usr/bin/plutil", "-remove", key, file); } catch { /* it was not there */ }
};
const asks = ["NSAudioCaptureUsageDescription", "NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription", "NSCameraUsageDescription", "NSMicrophoneUsageDescription"];
renameSync(inside("MacOS/Electron"), inside(`MacOS/${name}`));
plist(inside("Info.plist"), { CFBundleDisplayName: name, CFBundleName: name, CFBundleExecutable: name, CFBundleIdentifier: id, CFBundleIconFile: "icon.icns", CFBundleShortVersionString: version, CFBundleVersion: version,
  NSAppTransportSecurity: { NSAllowsLocalNetworking: true } }, ["ElectronAsarIntegrity", ...asks]);
const helpers = readdirSync(inside("Frameworks")).filter(item => item.startsWith("Electron Helper"));
for (const helper of helpers) {
  const kind = helper.slice("Electron Helper".length, -".app".length), called = `${name} Helper${kind}`, home = inside(`Frameworks/${called}.app`);
  renameSync(inside(`Frameworks/${helper}`), home);
  renameSync(join(home, `Contents/MacOS/Electron Helper${kind}`), join(home, `Contents/MacOS/${called}`));
  plist(join(home, "Contents/Info.plist"), { CFBundleDisplayName: called, CFBundleName: called, CFBundleExecutable: called, CFBundleIdentifier: `${id}.helper${kind.replace(/[^A-Za-z]/g, "")}` }, asks);
}

// What the application needs, and nothing of Electron's example or of languages nobody reads here.
rmSync(inside("Resources/default_app.asar")); rmSync(inside("Resources/electron.icns"));
const languages = new Set(["en.lproj", "zh_CN.lproj"]);
for (const folder of [inside("Resources"), inside("Frameworks/Electron Framework.framework/Versions/A/Resources")])
  for (const item of readdirSync(folder)) if (item.endsWith(".lproj") && !languages.has(item)) rmSync(join(folder, item), { recursive: true });
cpSync(at("dist"), inside("Resources/app/dist"), { recursive: true });
writeFileSync(inside("Resources/app/package.json"), JSON.stringify({ name: "evoloop-desktop", version, main: "dist/main.cjs" }));
for (const file of ["LICENSE", "LICENSES.chromium.html"]) cpSync(join(electron, file), inside(`Resources/${file === "LICENSE" ? "LICENSE.electron" : file}`));

// The icon is the product's mark, drawn from @evoloop/ui at each size macOS asks for, on the margin its icons have.
const drawing = mkdtempSync(join(tmpdir(), "evoloop-icon-")), set = join(drawing, "icon.iconset");
mkdirSync(set);
const drawn = readFileSync(fileURLToPath(import.meta.resolve("@evoloop/ui/logo.svg")), "utf8"), grid = /<svg[^>]* viewBox="([^"]+)"/.exec(drawn)?.[1];
if (!grid) throw new Error("the mark has no viewBox, so its size in the icon is not known");
const mark = drawn.replace(/<svg[^>]*>/, `<svg x="100" y="100" width="824" height="824" viewBox="${grid}">`);
writeFileSync(join(drawing, "icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${mark.slice(mark.indexOf("<svg"))}</svg>`);
for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2])
  run("/usr/bin/sips", "-s", "format", "png", "-z", String(size * scale), String(size * scale), join(drawing, "icon.svg"), "--out", join(set, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`));
run("/usr/bin/iconutil", "-c", "icns", set, "-o", inside("Resources/icon.icns"));
rmSync(drawing, { recursive: true });

// Electron's switches ("fuses") sit in its binary behind this text: version, count, then one character each. Off: running as plain Node, NODE_OPTIONS, --inspect,
// and extra rights for file: pages. With any of the first three another program could run its own code as this application, and ask the keychain for the token.
const binary = inside("Frameworks/Electron Framework.framework/Versions/A/Electron Framework"), bytes = readFileSync(binary), sentinel = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
const wire = bytes.indexOf(sentinel) + sentinel.length;
if (wire < sentinel.length || bytes.indexOf(sentinel, wire) !== -1 || bytes[wire] !== 1 || bytes[wire + 1] < 8) throw new Error("this Electron keeps its fuses differently; see electronjs.org/docs/latest/tutorial/fuses");
for (const fuse of [0, 2, ...measure ? [] : [3], 7]) bytes.write("0", wire + 2 + fuse, "latin1");
writeFileSync(binary, bytes);

// From the inside out: each signature covers those within.
const sign = path => run("/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", path);
const framework = "Frameworks/Electron Framework.framework/Versions/A";
for (const folder of [`${framework}/Libraries`, `${framework}/Helpers`]) for (const item of existsSync(inside(folder)) ? readdirSync(inside(folder)) : []) if (!item.endsWith(".json")) sign(inside(`${folder}/${item}`));
for (const item of readdirSync(inside("Frameworks"))) sign(inside(`Frameworks/${item}`));
sign(target);
run("/usr/bin/codesign", "--verify", "--deep", "--strict", target);
console.log(target);

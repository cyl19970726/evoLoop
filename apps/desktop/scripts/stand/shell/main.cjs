// The built client as it is, in a window nobody sees: whoever sits at this machine keeps their focus, their Dock and their browser. The client's own
// code is not changed; the few ways out of its window are taken over here, before it is loaded. Data directory, keychain and debugging port are
// switches of the command that starts it (scripts/ops/try-pr.mjs):
//   EVOLOOP_SHELL_APP=<worktree>/apps/desktop/dist/main.cjs EVOLOOP_SHELL_DIR=<directory> electron <here> --user-data-dir=<directory> --use-mock-keychain --remote-debugging-port=0
// In EVOLOOP_SHELL_DIR: `outside.log` says what would have left the window; `views.json` where each layer lies and whether it shows, five times a
// second (a page put on top is not on a screenshot of the page below); "1200 800" written into `size` resizes the window.
const { app, BrowserWindow, dialog, Notification, shell } = require("electron");
const { appendFileSync, readFileSync, realpathSync, renameSync, writeFileSync } = require("node:fs");
const { join, resolve, sep } = require("node:path");

const at = name => join(process.env.EVOLOOP_SHELL_DIR, name), log = (what, detail = "") => appendFileSync(at("outside.log"), `${new Date().toISOString()} ${what} ${detail}\n`);

if (process.platform === "darwin") { app.setActivationPolicy("accessory"); app.dock.show = async () => {}; app.dock.bounce = () => -1; }
app.focus = () => {};
shell.openExternal = async url => log("open outside", url);
shell.showItemInFolder = path => log("show in folder", path);
// Nobody sees the question, so nobody has agreed to anything.
const unanswered = args => { log("dialog", JSON.stringify(args.at(-1))); return args.at(-1)?.cancelId ?? -1; };
dialog.showMessageBox = async (...args) => ({ response: unanswered(args), checkboxChecked: false });
dialog.showMessageBoxSync = (...args) => unanswered(args);
dialog.showErrorBox = (...args) => log("error box", args.join(": "));
dialog.showOpenDialog = async (...args) => { unanswered(args); return { canceled: true, filePaths: [] }; };
dialog.showOpenDialogSync = (...args) => { unanswered(args); return undefined; };
dialog.showSaveDialog = async (...args) => { unanswered(args); return { canceled: true, filePath: "" }; };
dialog.showSaveDialogSync = (...args) => { unanswered(args); return ""; };
Notification.prototype.show = function () { log("notification", `${this.title}: ${this.body}`); };
app.setBadgeCount = count => { log("badge", String(count)); return true; };

// Shown, as far as the client can tell: a hidden window's page is not drawn.
BrowserWindow.prototype.show = function () { this.setOpacity(0); this.setIgnoreMouseEvents(true); this.showInactive(); };
BrowserWindow.prototype.focus = function () {};
BrowserWindow.prototype.moveTop = function () {};

let size = "";
setInterval(() => {
  const [window] = BrowserWindow.getAllWindows();
  if (!window) return;
  try {
    const asked = readFileSync(at("size"), "utf8").trim(), [width, height] = asked.split(/\s+/).map(Number);
    if (asked !== size && width > 0 && height > 0) { size = asked; window.setContentSize(width, height); }
  } catch { /* no size asked for */ }
  const views = window.contentView.children.map(view => ({ bounds: view.getBounds(), visible: view.getVisible(), address: view.webContents?.getURL().slice(0, 200) ?? null }));
  writeFileSync(at("views.json.new"), JSON.stringify({ size: window.getContentSize(), views }, null, 1)); renameSync(at("views.json.new"), at("views.json"));
}, 200).unref();

// The client of whoever sits here may be open. As it is loaded this one asks for the lock of its data directory, and in another's directory that
// brings the other's window to the front: so it leaves the moment it would go to a directory that is not its own.
const own = realpathSync(process.env.EVOLOOP_SHELL_DIR) + sep, setPath = app.setPath.bind(app);
const mine = to => {
  if ((resolve(to) + sep).startsWith(own)) return;
  console.error(`the client would use ${to}, which is not this trial's`);
  // Electron only begins to leave here, so nothing after this may run either.
  process.exit(1);
  throw new Error("not this trial's directory");
};
app.setPath = (name, to) => { if (name === "userData" || name === "sessionData") mine(to); setPath(name, to); };
app.setPath("userData", join(own, "data"));
require(process.env.EVOLOOP_SHELL_APP);
mine(app.getPath("userData"));

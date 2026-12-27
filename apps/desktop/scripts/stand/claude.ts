/**
 * `up --claude <config directory>`: the three seats and the Sessions of one's own are Claude, run by the program the pinned SDK carries and not by one
 * installed on this machine. It spends somebody's quota, so it is only used when asked for by name, never in CI, and only once that directory is
 * logged in. The login belongs to the directory (on macOS it is in the keychain, found by the directory's path): the stand neither copies nor removes
 * it, and `down` leaves the directory.
 *
 * The engine runs commands with full access, so it runs under `sandbox-exec`. In the home directory it can read only what it needs to start (the stand,
 * the config directory, this repository, Node and the keychain) and write only the stand and the config directory, and it cannot connect to the port
 * an instance uses by default. Outside the home directory the machine is open to it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const claudeModel = "claude-sonnet-5-6";
export const rounds = { atOnce: 2, steps: 60 };
export interface Claude { program: string; config: string; model: string; names: string[]; edit: string }

/** Where logins and instance settings are kept: closed even if something below would open them. */
const keptOut = [".codex", ".claude", ".claude.json", ".ssh", ".config", ".local/share", ".aws", ".netrc"];
/** What a seat may not see of the stand itself: the other identities and the way into the database. */
const secrets = ["tokens.json", "stand.json", "integrations.json", "agents.json", "identity", "database"];
const used = ".evoloop-stand";
/** Who the stand's identity file holds besides the seats. */
export const reserved = ["项目所有者", "另一个人", "只看小项目的人", "系统通知", "自己开的会话"];

const within = (path: string, place: string) => path === place || path.startsWith(place + sep);
const value = (options: string[], name: string) => { const at = options.indexOf(name); return at >= 0 ? options[at + 1] : undefined; };
/** As a shell takes it: whatever the path holds, it is one word. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The sandbox profile. A later rule wins over an earlier one. */
export function cage({ home, stand, config, readable }: { home: string; stand: string; config: string; readable: string[] }): string {
  const paths = (list: string[]) => list.map(path => `(subpath ${JSON.stringify(path)})`).join(" ");
  return ["(version 1)", "(allow default)",
    `(deny file-read* file-write* ${paths([home])})`,
    `(allow file-read* ${paths(readable)})`,
    `(allow file-read* file-write* ${paths([stand, config])})`,
    `(deny file-read* file-write* ${paths([...keptOut.map(name => join(home, name)), ...secrets.map(name => join(stand, name))])})`,
    "(allow file-read-metadata)",
    // The port an instance serves on unless told otherwise, and where `evoloop` goes when it is given no address.
    `(deny network-outbound (remote ip "localhost:4318"))`,
    ""].join("\n");
}

function caged(repository: string, stand: string, config: string, home: string): string {
  const node = dirname(dirname(realpathSync(process.execPath)));
  // `node_modules` may be a link to another checkout's, and the engine and `evoloop` are read from where it really is.
  return cage({ home, stand, config, readable: [repository, realpathSync(join(repository, "node_modules")), node, join(home, "Library/Keychains"), join(home, "Library/Preferences")] });
}

/** Everything that can be wrong is looked at before anything is made. `stand` is where the stand is going to be. */
export function claudeEngine(repository: string, stand: string, options: string[]): Claude {
  if (process.env.CI) throw new Error("--claude asks a model and is never run in CI");
  if (!existsSync("/usr/bin/sandbox-exec")) throw new Error("--claude needs macOS: it cages the engine with sandbox-exec");
  const asked = value(options, "--claude"), home = realpathSync(process.env.HOME!), repo = realpathSync(repository);
  if (!asked || asked.startsWith("--")) throw new Error("--claude needs the directory the engine logs in to: --claude <config directory>");
  if (!existsSync(asked) || !statSync(asked).isDirectory()) throw new Error(`--claude: there is no directory "${asked}"`);
  const config = realpathSync(asked);
  // The engine may write the whole of it, `down` deletes the whole stand, and this repository is public.
  if (within(home, config) || [...keptOut.map(name => join(home, name))].some(place => within(config, place) || within(place, config))
    || within(config, stand) || within(stand, config) || within(config, repo)) throw new Error(`--claude: "${config}" cannot be the engine's own directory; give one of its own`);
  // The service takes the path of a seat's `evoloop` only in these characters.
  if (!/^[A-Za-z0-9_./-]+$/.test(stand)) throw new Error(`--claude: the stand's path may hold only letters, digits, "." "_" "-" and "/": ${stand}`);
  if (keptOut.some(name => within(stand, join(home, name)))) throw new Error(`--claude: the engine could not read a stand under "${stand}"`);
  // A ledger with no mark of a stand beside it is some service's own records.
  if (existsSync(join(config, "evoloop-ledger")) && !existsSync(join(config, used))) throw new Error(`--claude: "${config}" holds a service's records already; give one of its own`);
  const program = createRequire(join(repo, "packages/adapter-claude-agent-sdk/package.json")).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`);
  // Asked from inside the cage, so that what is said here is what the engine will find.
  const status = spawnSync("/usr/bin/sandbox-exec", ["-p", caged(repo, stand, config, home), program, "auth", "status"],
    { cwd: config, encoding: "utf8", timeout: 60_000, env: { HOME: home, USER: userInfo().username, LOGNAME: userInfo().username, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, CLAUDE_CONFIG_DIR: config, DISABLE_AUTOUPDATER: "1" } });
  let loggedIn = false;
  try { loggedIn = (JSON.parse(status.stdout) as { loggedIn?: boolean }).loggedIn === true; }
  catch { throw new Error(`the engine could not say whether it is logged in: ${(status.stderr || status.error?.message || `exit ${status.status}`).slice(0, 600)}`); }
  if (!loggedIn) throw new Error(`没登录，停下。先在终端里登一次，再起试场：CLAUDE_CONFIG_DIR=${quoted(config)} claude auth login`);
  return { program, config, model: value(options, "--model") ?? claudeModel, ...seats(options) };
}

/** `--seats a,b,c`: the first is the one the others report to. `--edit <name>`: the one whose directory is a branch of its own; the rest only look. */
export function seats(options: string[]): { names: string[]; edit: string } {
  const names = (value(options, "--seats") ?? "统筹,开发甲,开发乙").split(/[,，]/).map(name => name.trim()).filter(Boolean);
  if (names.length < 2 || new Set(names).size !== names.length || names.some(name => /[/\\]/.test(name))) throw new Error("--seats needs at least two names, each once: --seats 统筹,开发甲,开发乙");
  const taken = names.find(name => reserved.includes(name));
  if (taken) throw new Error(`--seats: "${taken}" is an identity of the stand already`);
  const edit = value(options, "--edit") ?? names[1]!;
  if (!names.includes(edit)) throw new Error(`--edit: "${edit}" is not one of the seats: ${names.join("，")}`);
  return { names, edit };
}

export interface Identities {
  origin: string;
  /** Each seat's Session: the credential `evoloop` uses there and the project it is of. */
  seats: { sessionId: string; projectId: string; token: string }[];
  /** For a Session that is not a seat. */
  others: { projectId: string; token: string };
}

/**
 * Writes what a seat finds in the stand, the program the coordinator is to start, and each seat's `evoloop` as the service calls it to see that the
 * seat signs for itself (`runtime.materialCli`).
 */
export function makeClaudeEngine(root: string, repository: string, { program, config }: Claude, { origin, seats, others }: Identities): { executable: string; cli: (sessionId: string) => string } {
  const home = realpathSync(process.env.HOME!), repo = realpathSync(repository), bin = join(root, "bin"), profile = join(root, "engine.sb"), executable = join(root, "claude", "claude");
  const user = userInfo().username, identity = join(root, "identity"), state = join(root, "xdg/evoloop");
  for (const dir of [dirname(executable), identity, state]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(config, used), "A trial stand's engine has used this directory. apps/desktop/scripts/stand/claude.ts\n");
  writeFileSync(profile, caged(repo, root, config, home));
  writeFileSync(join(root, "gitconfig"), "[user]\n\tname = 试场\n\temail = stand@example.invalid\n[commit]\n\tgpgsign = false\n");
  // A login shell puts the system's directories in front again; the stand's `gh` stays first.
  for (const name of [".zprofile", ".zshrc", ".bash_profile"]) writeFileSync(join(root, name), `export PATH=${quoted(bin)}:"$PATH"\n`);
  const evoloop = `exec ${quoted(process.execPath)} ${quoted(join(repo, "apps/cli/dist/main.js"))} "$@"\n`;
  const set = (values: Record<string, string>) => Object.entries(values).map(([name, text]) => `export ${name}=${quoted(text)}`).join("\n");
  writeFileSync(join(bin, "evoloop"), `#!/bin/sh\n${evoloop}`, { mode: 0o755 });
  const cli = (sessionId: string) => join(bin, `cli-${sessionId}`);
  for (const [name, { projectId, token }] of [...seats.map(seat => [seat.sessionId, seat] as const), ["others", others] as const]) {
    writeFileSync(join(identity, name), token, { mode: 0o600 });
    writeFileSync(join(identity, `${name}.project`), projectId, { mode: 0o600 });
    // In a seat's shell the credential is there already; the service has none and reads the seat's.
    if (name !== "others") writeFileSync(cli(name), `#!/bin/sh
${set({ EVOLOOP_API_URL: origin, EVOLOOP_PROJECT: projectId, EVOLOOP_STATE_DIR: join(state, name) })}
[ -n "\${EVOLOOP_TOKEN:-}" ] || EVOLOOP_TOKEN="$(cat ${quoted(join(identity, name))})" || exit 1
export EVOLOOP_TOKEN
${evoloop}`, { mode: 0o755 });
  }
  const note = `import { note } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL("pids.mjs", import.meta.url))).href)}; note(process.argv[1], Number(process.argv[2]), "Claude 引擎");`;
  // The credential is read here, outside the cage, so that a seat has its own and no other. The process keeps its id through both `exec`s.
  writeFileSync(executable, `#!/bin/sh
${quoted(process.execPath)} --input-type=module -e ${quoted(note)} ${quoted(root)} $$
${set({ HOME: home, USER: user, LOGNAME: user, SHELL: "/bin/zsh", ZDOTDIR: root,
    XDG_CONFIG_HOME: join(root, "xdg/config"), XDG_CACHE_HOME: join(root, "xdg/cache"), XDG_DATA_HOME: join(root, "xdg/data"),
    npm_config_userconfig: join(root, "xdg/npmrc"), npm_config_cache: join(root, "xdg/npm"), GH_CONFIG_DIR: join(root, "gh"),
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "试场", GIT_AUTHOR_EMAIL: "stand@example.invalid", GIT_COMMITTER_NAME: "试场", GIT_COMMITTER_EMAIL: "stand@example.invalid",
    DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", EVOLOOP_API_URL: origin })}
export PATH=${quoted(bin)}:"$PATH"
session="\${EVOLOOP_SESSION_ID:-others}"
who=${quoted(identity)}/"$session"
[ -f "$who" ] || who=${quoted(join(identity, "others"))}
EVOLOOP_TOKEN="$(cat "$who")" || exit 1
EVOLOOP_PROJECT="$(cat "$who.project")" || exit 1
EVOLOOP_STATE_DIR=${quoted(state)}/"$session"
export EVOLOOP_TOKEN EVOLOOP_PROJECT EVOLOOP_STATE_DIR
exec /usr/bin/sandbox-exec -f ${quoted(profile)} ${quoted(program)} "$@"
`, { mode: 0o755 });
  return { executable, cli };
}

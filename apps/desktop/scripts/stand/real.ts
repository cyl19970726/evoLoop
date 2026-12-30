/**
 * `up --real`: the real Codex program instead of the stand-in, asking a model through a gateway on this machine that speaks the Responses API, so no
 * ChatGPT login is needed. It spends somebody's model quota, so it is only used when asked for by name, and never in CI. Its CODEX_HOME is the
 * stand's own and nothing of `~/.codex` is read or copied. The gateway's address and the program come from the caller, not from this repository.
 *
 * The engine runs commands with full access, as sessions do. On macOS it is started under `sandbox-exec`, which keeps it and everything it starts
 * out of the places logins and instance settings are kept. That is all it does: the rest of the machine is open to it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const engineVersion = "0.170.0";
export const defaultModel = "kimi-code-cn/kimi-for-coding";
interface Listed { id: string; context_window?: number; max_context_window?: number; reasoning_levels?: string[]; modalities?: { input?: string[] } }
export interface Real { codex: string; gateway: string; model: string; listed: Listed }

const value = (options: string[], name: string) => { const at = options.indexOf(name); return at >= 0 ? options[at + 1] : undefined; };

/** Everything that can be wrong is looked at before anything is made. */
export async function realEngine(options: string[]): Promise<Real> {
  if (process.env.CI) throw new Error("--real asks a model and is never run in CI");
  if (!existsSync("/usr/bin/sandbox-exec")) throw new Error("--real needs macOS: it keeps the engine out of the login directories with sandbox-exec");
  const gateway = (value(options, "--gateway") ?? process.env.EVOLOOP_STAND_GATEWAY)?.replace(/\/+$/, ""), model = value(options, "--model") ?? defaultModel;
  if (!gateway) throw new Error("--real needs the gateway's address: --gateway http://127.0.0.1:<port>/v1, or EVOLOOP_STAND_GATEWAY");
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+(\/|$)/.test(gateway)) throw new Error("--real only talks to a gateway on this machine");
  const asked = value(options, "--codex") ?? process.env.EVOLOOP_STAND_CODEX ?? "codex";
  let codex: string, version: string;
  try {
    codex = realpathSync(asked.includes("/") ? asked : execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", asked]).toString().trim());
    // Somewhere with no configuration of anybody's, so that asking the version reads none.
    version = execFileSync(codex, ["--version"], { env: { PATH: process.env.PATH, HOME: "/var/empty", CODEX_HOME: "/var/empty" }, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch { throw new Error(`no Codex at "${asked}": give --codex <path> or EVOLOOP_STAND_CODEX`); }
  if (version !== `codex-cli ${engineVersion}`) throw new Error(`${codex} is "${version}", the stand's coordinator is set up for ${engineVersion}: give --codex <path>`);
  const listed = await fetch(`${gateway}/models`, { signal: AbortSignal.timeout(5000) }).then(reply => reply.json() as Promise<{ data?: Listed[] }>, () => null);
  if (!listed?.data) throw new Error(`nothing answers at ${gateway}/models`);
  const found = listed.data.find(entry => entry.id === model);
  if (!found) throw new Error(`the gateway has no model "${model}". It has: ${listed.data.map(entry => entry.id).join(", ")}`);
  return { codex, gateway, model, listed: found };
}

type Entry = Record<string, unknown>;
/**
 * What the program is told of one model behind the gateway. One it carries itself ("codex/gpt-6.2-sol" is its `gpt-6.2-sol`) keeps its own entry: its own
 * instructions, tools and way of asking. Only the name changes, and what the gateway gives less of; a size of 0 or an empty list of its says nothing. With another model's entry it behaves like that one:
 * an old one's words made it refuse to run the command it was given. Any other model gets an entry made from a plain one the program carries, with
 * the `apply_patch` tool: only of a file written through it does the program say how far the writing has come.
 */
export function entryOf(bundled: Entry[], { id, context_window, max_context_window, reasoning_levels, modalities }: Listed): Entry {
  const own = bundled.find(entry => entry.slug === id.slice(id.lastIndexOf("/") + 1));
  if (own) {
    const least = (size: unknown, given?: number) => Math.min(Number(size), given || Infinity), both = <T,>(mine: T[], given: string[] | undefined, name: (one: T) => string) => given?.length ? mine.filter(one => given.includes(name(one))) : mine;
    const levels = both(own.supported_reasoning_levels as { effort: string }[], reasoning_levels, one => one.effort);
    if (!levels.length) throw new Error(`the gateway takes "${id}" at none of the depths this Codex knows`);
    return { ...own, slug: id, visibility: "list", context_window: least(own.context_window, context_window), max_context_window: least(own.max_context_window, max_context_window || context_window),
      input_modalities: both(own.input_modalities as string[], modalities?.input, one => one), supported_reasoning_levels: levels,
      default_reasoning_level: levels.some(({ effort }) => effort === own.default_reasoning_level) ? own.default_reasoning_level : levels[0]!.effort };
  }
  const plain = bundled.find(entry => !entry.tool_mode && !entry.use_responses_lite);
  if (!plain) throw new Error("this Codex carries no plain model entry to start from");
  const efforts = (reasoning_levels ?? ["low", "high"]).filter(level => level !== "none"), window = Math.min(context_window ?? 128_000, 272_000);
  return { ...plain, slug: id, display_name: id, description: "A model behind the stand's gateway.", priority: 1, visibility: "list",
    context_window: window, max_context_window: window, input_modalities: (modalities?.input ?? ["text"]).filter(kind => kind === "text" || kind === "image"),
    supported_reasoning_levels: efforts.map(effort => ({ effort, description: effort })), default_reasoning_level: efforts[0],
    model_messages: null, apply_patch_tool_type: "freeform", supports_search_tool: false, supports_image_detail_original: false,
    service_tiers: [], additional_speed_tiers: [], availability_nux: null, upgrade: null };
}

/** The coordinator only reserves a Session for a model the program lists, and the program only lists its own. So the list is replaced, at this moment, by one with this model in it. */
function catalog(codex: string, codexHome: string, listed: Listed): string {
  const bundled = JSON.parse(execFileSync(codex, ["debug", "models", "--bundled"], { env: { PATH: process.env.PATH, HOME: codexHome, CODEX_HOME: codexHome },
    stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 }).toString()) as { models: Entry[] };
  const file = join(codexHome, "models.json");
  writeFileSync(file, JSON.stringify({ models: [entryOf(bundled.models, listed)] }));
  return file;
}

/** Writes the engine's own home and the program the coordinator is to start. */
export function makeRealEngine(root: string, program: string, { codex, gateway, model, listed }: Real): { codexHome: string } {
  const codexHome = join(root, "codex-home"), home = realpathSync(process.env.HOME!), bin = join(root, "bin"), profile = join(root, "engine.sb");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(codexHome, "config.toml"), `model = ${JSON.stringify(model)}\nmodel_provider = "gateway"\nmodel_catalog_json = ${JSON.stringify(catalog(codex, codexHome, listed))}\nweb_search = "disabled"\ncheck_for_update_on_startup = false\n\n[model_providers.gateway]\nname = "gateway"\nbase_url = ${JSON.stringify(gateway)}\nwire_api = "responses"\nrequires_openai_auth = false\n\n[analytics]\nenabled = false\n`);
  // The stand's `gh` stays first in a login shell too, which puts the system's directories in front again.
  for (const name of [".zprofile", ".bash_profile"]) writeFileSync(join(root, name), `export PATH='${bin}':"$PATH"\n`);
  const kept = [".codex", ".claude", ".claude.json", ".ssh", ".config", ".local/share", ".aws", ".netrc"].map(name => `(subpath ${JSON.stringify(join(home, name))})`);
  // Later rules win. The program itself may sit inside one of those places: its own directory, and the tools beside it, stay readable.
  const own = [dirname(codex), join(dirname(dirname(codex)), "path")].map(path => `(subpath ${JSON.stringify(path)})`);
  writeFileSync(profile, `(version 1)\n(allow default)\n(deny file-read* file-write* ${kept.join(" ")})\n(allow file-read* ${own.join(" ")})\n(allow file-read-metadata)\n`);
  const note = `import { note } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL("pids.mjs", import.meta.url))).href)}; note(process.argv[1], Number(process.argv[2]), "真引擎");`;
  // The process keeps its id and start through both `exec`s, so it is written down as itself.
  writeFileSync(program, `#!/bin/sh\n'${process.execPath}' --input-type=module -e '${note}' '${root}' $$\nexport PATH='${bin}':"$PATH"\nexec /usr/bin/sandbox-exec -f '${profile}' '${codex}' "$@"\n`, { mode: 0o755 });
  return { codexHome };
}

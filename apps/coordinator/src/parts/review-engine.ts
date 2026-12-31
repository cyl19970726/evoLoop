import { ClaudeAgentSdkAdapter } from "@evoloop/adapter-claude-agent-sdk";
import { CodexAppServerAdapter } from "@evoloop/adapter-codex-app-server";
import type { RuntimeProvider } from "@evoloop/contracts/runtime";
import type { Shared } from "./shared.js";
import type { OwnSessionReviewDeps } from "../own-sessions/reviews.js";

type RuntimeConfiguration = NonNullable<Shared["integrations"]["runtime"]>;

/**
 * The engine of one review of an own Session (docs/architecture/own-sessions.md, 请另一个 AI 审): a process of its own for each, gone when the review is over,
 * so that nothing it was allowed and nothing it left running outlives it. It has to be kept to the copy it looks at. `runtime.review` names engines that were put
 * in a cage by whoever installed them; without one Codex keeps what it runs to that directory itself, and Claude Code, which would not, is not asked.
 */
export function reviewEngine(runtime: () => RuntimeConfiguration | undefined, driven: (config: RuntimeConfiguration) => readonly RuntimeProvider[]): Pick<OwnSessionReviewDeps, "engines" | "turn"> {
  const usable = () => { const config = runtime(); return config?.enabled ? driven(config).filter(provider => provider === "codex" || !!config.review?.claude) : []; };
  return {
    engines: usable,
    turn: async (provider, { instructions, ...spec }) => {
      const config = runtime();
      if (!config || !usable().includes(provider)) return null;
      const caged = config.review?.[provider];
      const engine = provider === "claude"
        ? new ClaudeAgentSdkAdapter({ configDir: config.claude!.configRoot, executable: caged!, contextMode: config.claude!.contextMode, ...(config.claude!.maxBudgetUsd ? { maxBudgetUsd: config.claude!.maxBudgetUsd } : {}) })
        : new CodexAppServerAdapter({ ...(caged ?? config.executable ? { executable: (caged ?? config.executable)! } : {}), expectedVersion: `codex-cli ${config.protocolVersion}`, protocolCheck: config.protocolCheck,
          ...(config.minimumVersion ? { minimumVersion: `codex-cli ${config.minimumVersion}` } : {}), blockedVersions: config.blockedVersions.map(version => `codex-cli ${version}`),
          ...(config.codexHome ? { codexHome: config.codexHome } : {}) });
      try { await engine.open(); return await engine.trialTurn({ ...spec, review: { instructions, caged: !!caged } }); }
      catch (error) { return { outcome: "error", detail: (error instanceof Error ? error.message : "the engine did not start").slice(0, 300), usage: null }; }
      finally { await engine.close().catch((error: unknown) => { console.warn(`The engine of a review did not end: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`); }); }
    },
  };
}

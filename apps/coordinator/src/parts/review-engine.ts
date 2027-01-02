import { ClaudeAgentSdkAdapter } from "@evoloop/adapter-claude-agent-sdk";
import { CodexAppServerAdapter, commandPreview, redactSecrets } from "@evoloop/adapter-codex-app-server";
import type { RuntimeProvider } from "@evoloop/contracts/runtime";
import type { Shared } from "./shared.js";
import type { OwnSessionReviewDeps } from "../own-sessions/reviews.js";

type RuntimeConfiguration = NonNullable<Shared["integrations"]["runtime"]>;

/**
 * The engine of one review of an own Session (docs/architecture/own-sessions.md, 请另一个 AI 审): a process of its own for each, gone when the review is over,
 * so that nothing it was allowed and nothing it left running outlives it. It is one that whoever installed it put in a cage (`runtime.review`): the cage is told
 * which copy it may write in, and an engine without one is not asked, for what it runs would write wherever the service may.
 */
export function reviewEngine(runtime: () => RuntimeConfiguration | undefined, driven: (config: RuntimeConfiguration) => readonly RuntimeProvider[]): Pick<OwnSessionReviewDeps, "engines" | "turn"> {
  const usable = () => { const config = runtime(); return config?.enabled ? driven(config).filter(provider => !!config.review?.[provider]) : []; };
  return {
    engines: usable,
    turn: async (provider, { instructions, step, ...spec }) => {
      const config = runtime();
      if (!config || !usable().includes(provider)) return null;
      const executable = config.review![provider]!, environment = { ...process.env, EVOLOOP_REVIEW_COPY: spec.cwd };
      const engine = provider === "claude"
        ? new ClaudeAgentSdkAdapter({ configDir: config.claude!.configRoot, executable, environment, envPassthrough: ["EVOLOOP_REVIEW_COPY"], contextMode: config.claude!.contextMode, commandText: { preview: commandPreview, redact: redactSecrets }, ...(config.claude!.maxBudgetUsd ? { maxBudgetUsd: config.claude!.maxBudgetUsd } : {}) })
        : new CodexAppServerAdapter({ executable, environment, expectedVersion: `codex-cli ${config.protocolVersion}`, protocolCheck: config.protocolCheck,
          ...(config.minimumVersion ? { minimumVersion: `codex-cli ${config.minimumVersion}` } : {}), blockedVersions: config.blockedVersions.map(version => `codex-cli ${version}`),
          ...(config.codexHome ? { codexHome: config.codexHome } : {}) });
      try { await engine.open(); return await engine.trialTurn({ ...spec, review: { instructions, step } }); }
      catch (error) { return { outcome: "error", detail: (error instanceof Error ? error.message : "the engine did not start").slice(0, 300), usage: null }; }
      finally { await engine.close().catch((error: unknown) => { console.warn(`The engine of a review did not end: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`); }); }
    },
  };
}

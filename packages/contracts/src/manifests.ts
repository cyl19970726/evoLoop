import { z } from "zod";
import { teamConfigureCommandSchema } from "./team-spec.js";
import { flowCommandSchema } from "./flow.js";
import { roleSettingsCommandSchema } from "./role-settings.js";

/**
 * Commands written from YAML manifests (`team.yml`, `flow.yml`, the settings of `role.yml`). They are commands like any other and go through
 * `POST /api/commands`, but they are not in the shared `commandSchema`: the workbench validates every command it sends
 * with that one schema in its first load, and it never writes a team or a Flow. The service, the coordinator and the
 * CLI pick this schema when `isManifestCommand` says so.
 */
export const manifestCommandSchema = z.discriminatedUnion("type", [teamConfigureCommandSchema, flowCommandSchema, roleSettingsCommandSchema]);
export type ManifestCommand = z.infer<typeof manifestCommandSchema>;
export type ManifestCommandInput = z.input<typeof manifestCommandSchema>;
const manifestTypes: ReadonlySet<unknown> = new Set(manifestCommandSchema.options.map(option => option.shape.type.value));
export const isManifestCommand = (input: unknown): boolean =>
  typeof input === "object" && input !== null && manifestTypes.has((input as { type?: unknown }).type);

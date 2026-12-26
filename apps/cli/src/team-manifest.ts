import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { isAlias, isNode, parseDocument, visit } from "yaml";
import { z } from "zod";
import { commandSchema, type Command } from "@evoloop/contracts";
import { roleBootstrapProposalSchema, roleProposalSchema } from "@evoloop/contracts/roles";
import { teamSchema } from "@evoloop/contracts/team-spec";
import { flowNameSchema, flowSpecSchema } from "@evoloop/contracts/flow";
import { manifestCommandSchema } from "@evoloop/contracts/manifests";
import { roleSettingsSpecSchema } from "@evoloop/contracts/role-settings";
import { RequestInputError } from "./requests.js";

const base = { apiVersion: z.literal("evoloop/v1"), projectId: z.uuid(), expectedVersion: z.number().int().nonnegative() };
const reason = z.string().trim().min(1).max(4000);
const manifestSchema = z.discriminatedUnion("kind", [
  // Without firstTaskId the file is the first Role of an empty project (role.bootstrap) or a revision of it.
  z.strictObject({ ...base, kind: z.literal("Role"), roleId: z.uuid(), spec: z.union([roleProposalSchema, roleBootstrapProposalSchema]), reason: reason.optional(),
    // How the Role runs, apart from its decided text: written by role.settings.configure, not by a Role revision.
    skills: roleSettingsSpecSchema.shape.skills, can: roleSettingsSpecSchema.shape.can, runtime: roleSettingsSpecSchema.shape.runtime,
    needs: roleSettingsSpecSchema.shape.needs,
    settingsVersion: z.number().int().nonnegative().optional() }),
  z.strictObject({ ...base, kind: z.literal("Team"), spec: teamSchema, reason }),
  z.strictObject({ ...base, kind: z.literal("Flow"), name: flowNameSchema, spec: flowSpecSchema, reason }),
]);
const maxSize = 256 * 1024;

export async function readManifest(path: string, kind: "role" | "team" | "flow") {
  const file = await open(path, "r");
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxSize) throw new RequestInputError("Use one YAML file of at most 256 KiB.");
    bytes = Buffer.alloc(maxSize + 1);
    const count = (await file.read(bytes)).bytesRead;
    if (count !== stat.size) throw new RequestInputError("Manifest changed during read. Preview it again.");
    bytes = bytes.subarray(0, count);
  } finally { await file.close(); }

  let value: unknown;
  try {
    const doc = parseDocument(new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      { version: "1.2", schema: "core", uniqueKeys: true, stringKeys: true, prettyErrors: false });
    if (doc.errors.length || doc.warnings.length || doc.directives.yaml.explicit) throw new Error();
    visit(doc, (_, node, path) => {
      if (path.length > 32 || isAlias(node) || isNode(node) && (node.tag || "anchor" in node && node.anchor)) throw new Error();
    });
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new RequestInputError("Use one plain YAML 1.2 document without duplicate keys, directives, anchors, aliases or tags.");
  }
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) {
    // Each field with its reason: what is wrong is otherwise a guess. A reason names keys, member names and what was expected; other values in the file are not repeated.
    const fields = parsed.error.issues.slice(0, 4).map(i => `${i.path.join(".") || "(root)"} (${i.message})`);
    throw new RequestInputError("Invalid manifest fields: " + fields.join(", ") + ". Check the matching command schema.");
  }
  const m = parsed.data;
  if (m.kind.toLowerCase() !== kind) throw new RequestInputError("Manifest kind does not match this command.");
  const { projectId, expectedVersion } = m;
  // Without firstTaskId: the first Role of an empty project at expectedVersion 0, a revision of that Role above it.
  const bootstrap = m.kind === "Role" && !("firstTaskId" in m.spec) && !expectedVersion;
  if (bootstrap && !m.reason) throw new RequestInputError("A first Role (no firstTaskId) has expectedVersion 0 and a reason.");
  if (m.kind === "Role" && !bootstrap && !expectedVersion && m.reason) throw new RequestInputError("reason applies to a revision only.");
  if (m.kind === "Role" && expectedVersion && !m.reason) throw new RequestInputError("A Role revision needs a reason.");
  // A revision without firstTaskId is only for the bootstrapped Leader, and keeps it the system Lead.
  if (m.kind === "Role" && expectedVersion && !("firstTaskId" in m.spec) && (m.spec.templateKey !== "lead" || m.spec.roleClass !== "system"))
    throw new RequestInputError("A Role revision without a firstTaskId keeps templateKey lead and roleClass system.");
  const intent = m.kind === "Team"
    ? { type: "team.configure", projectId, expectedVersion, spec: m.spec, reason: m.reason }
    : m.kind === "Flow" ? { type: "flow.configure", projectId, name: m.name, expectedVersion, spec: m.spec, reason: m.reason }
    : bootstrap ? { type: "role.bootstrap", projectId, roleId: m.roleId, proposal: m.spec, reason: m.reason }
    : { type: expectedVersion ? "role.revise" : "role.propose", projectId, roleId: m.roleId, proposal: m.spec,
        ...(expectedVersion ? { expectedVersion, reason: m.reason } : {}) };
  let settingsIntent: Record<string, unknown> | undefined;
  if (m.kind === "Role") {
    const settings = { ...(m.skills ? { skills: m.skills } : {}), ...(m.can ? { can: m.can } : {}), ...(m.runtime ? { runtime: m.runtime } : {}),
      ...(m.needs ? { needs: m.needs } : {}) };
    if (Object.keys(settings).length) {
      const spec = roleSettingsSpecSchema.safeParse(settings);
      if (!spec.success) throw new RequestInputError("Invalid manifest fields: " + spec.error.issues.slice(0, 4).map(i => i.message).join(", "));
      settingsIntent = { type: "role.settings.configure", projectId, roleId: m.roleId, expectedVersion: m.settingsVersion ?? 0, spec: spec.data,
        reason: m.reason ?? "Set from role.yml" };
    } else if (m.settingsVersion !== undefined) throw new RequestInputError("settingsVersion applies only with skills, can, runtime or needs.");
  }
  // The digest covers the exact input, including review edits. An operation ID is issued only at explicit apply.
  const hash = createHash("sha256").update(bytes).digest("hex");
  // `override` lets a directory apply set what the applied project decides: the current versions, revise instead of
  // propose, the project.create operation of a bootstrap.
  const command = (operationId: string, override: Record<string, unknown> = {}): Command =>
    m.kind !== "Role" ? manifestCommandSchema.parse({ ...intent, ...override, operationId }) : commandSchema.parse({ ...intent, ...override, operationId });
  const settingsCommand = settingsIntent ? (operationId: string, override: Record<string, unknown> = {}): Command =>
    manifestCommandSchema.parse({ ...settingsIntent, ...override, operationId }) : undefined;
  return { projectId, hash, intent, command, ...(settingsIntent ? { settingsIntent } : {}), settingsCommand };
}

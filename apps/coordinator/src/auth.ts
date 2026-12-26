import { createHash, timingSafeEqual } from "node:crypto";
import { authConfigSchema as writtenIdentities, hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession,
  parseAuthConfig, principalFromAuthEntry, tokenFingerprintPrefix, type AuthConfig, type Permission, type Principal } from "@evoloop/contracts";
export { legacyAuthConfigSchema, migrateLegacyAuthConfig, parseAuthConfig,
  type AuthConfig, type LegacyAuthConfig } from "@evoloop/contracts";

const fingerprintOf = (token: string | Buffer) => createHash("sha256").update(tokenFingerprintPrefix).update(token).digest("hex");
const fingerprint = (entry: AuthConfig[number]) => entry.tokenFingerprint ?? fingerprintOf(entry.token ?? "");
/** One token is one identity, also where one entry has the token and another its fingerprint. */
export const authConfigSchema = writtenIdentities.refine(items => new Set(items.map(fingerprint)).size === items.length, "Tokens must be unique");
/** Reads what stands in the identity file. What a JSON error quotes may be a token, so it is not repeated. */
export function readIdentities(text: string): AuthConfig {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("The identity file is not valid JSON."); }
  return authConfigSchema.parse(parseAuthConfig(value));
}

/** A study declaration keeps authority only while its actual reviewer credential remains configured. */
export function hasCurrentStudyReviewer(credentials: AuthConfig, projectId: string, actorId: string): boolean {
  const entries = credentials.filter(entry => entry.actorId === actorId && entry.projectIds.includes(projectId));
  // Equivalent tokens for one identity may overlap during rotation. Never combine partial grants.
  return entries.length > 0 && entries.every(entry => {
    const principal = principalFromAuthEntry(entry);
    return hasDecisionAuthority(principal, projectId, "management");
  });
}
/**
 * Some single credential of this actor grants every listed permission in the project. Grants of different credentials
 * are never added together: a request authenticates as exactly one credential (authenticate below).
 */
export function credentialGrants(credentials: AuthConfig, projectId: string, actorId: string,
  permissions: readonly Permission[], options: { decisions?: boolean } = {}): boolean {
  return credentials.some(entry => entry.actorId === actorId && entry.projectIds.includes(projectId) &&
    permissions.every(permission => entry.permissions.includes(permission)) &&
    (!options.decisions || entry.identityKind === "human" || entry.decisions === true));
}
/** Whether this identity is a person in the project. One the file does not hold (a Hub account) is not known to be one. */
export const isProjectPerson = (credentials: AuthConfig, projectId: string, actorId: string): boolean =>
  credentials.some(entry => entry.actorId === actorId && entry.projectIds.includes(projectId) && entry.identityKind === "human");
/** Reads the identity file once and answers for every member of one project. */
export type PersonsOf = (projectId: string) => Promise<(actorId: string) => boolean>;
/** For what is only read: a file that cannot be read makes nobody known for a person, and is told to `failed` once until it can be read again. */
export function personsWhereReadable(identities: () => Promise<AuthConfig>, failed: (error: unknown) => void): PersonsOf {
  let told = false;
  return async projectId => {
    try { const read = await identities(); told = false; return actorId => isProjectPerson(read, projectId, actorId); }
    catch (error) { if (!told) failed(error); told = true; return () => false; }
  };
}
/** The generic current-writer check: membership plus at least one object-write class. Object-specific gates follow. */
export const isProjectWriter = (credentials: AuthConfig, projectId: string, actorId: string): boolean =>
  credentials.some(entry => {
    const principal = principalFromAuthEntry(entry);
    return principal.actorId === actorId && isProjectMember(principal, projectId) &&
      ["task", "document", "session"].some(permission => hasPermission(principal, projectId, permission as Permission));
  });

export function credentialMember(credentials: AuthConfig, projectId: string, actorId: string): Principal | null {
  const entry = credentials.find(value => value.actorId === actorId && value.projectIds.includes(projectId));
  return entry ? principalFromAuthEntry(entry) : null;
}

export function credentialMayReadSession(credentials: AuthConfig, projectId: string, actorId: string, sessionId: string): boolean {
  return credentials.some(entry => {
    if (entry.actorId !== actorId) return false;
    const principal = principalFromAuthEntry(entry);
    return hasPermission(principal, projectId, "session") && mayAccessSession(principal, projectId, sessionId);
  });
}

export function localDecisionPrincipal(entry: AuthConfig[number]): Principal {
  const principal = principalFromAuthEntry(entry);
  // Keep credential-derived identifiers out of serialized session and audit responses.
  return Object.defineProperty(principal, "decisionSubject", {
    value: JSON.stringify(["local", principal.identityKind, fingerprint(entry)]),
  });
}

export function authenticate(header: string | undefined, credentials: AuthConfig): Principal | null {
  if (!header?.startsWith("Bearer ")) return null;
  const token = Buffer.from(header.slice(7)), print = Buffer.from(fingerprintOf(token));
  for (const entry of credentials) {
    const [given, expected] = entry.token === undefined ? [print, Buffer.from(fingerprint(entry))] : [token, Buffer.from(entry.token)];
    if (given.length === expected.length && timingSafeEqual(given, expected)) return localDecisionPrincipal(entry);
  }
  return null;
}

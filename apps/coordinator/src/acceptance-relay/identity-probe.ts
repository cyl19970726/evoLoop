// A response printed by a wrapper could be from another coordinator. Only an
// authenticated request observed by this process can answer its pending challenge.
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hasPermission, type Principal } from "@evoloop/contracts";

const exec = promisify(execFile);
export class AcceptanceIdentityProbe {
  private readonly pending = new Map<string, (principal: Principal) => void>();

  observe = (challenge: string, principal: Principal) => {
    this.pending.get(challenge)?.(principal);
  };

  async verify(command: string, projectId: string, actorId: string): Promise<boolean> {
    if (!/^\/[A-Za-z0-9_./-]+(?: \/[A-Za-z0-9_./-]+)?$/.test(command)) return false;
    const [executable, ...args] = command.split(" ");
    const challenge = randomUUID();
    let verified = false;
    this.pending.set(challenge, principal => {
      verified = principal.actorId === actorId && principal.identityKind !== "human" &&
        hasPermission(principal, projectId, "task");
    });
    try {
      await exec(executable!, [...args, "get", `/api/session?acceptanceChallenge=${challenge}`],
        { timeout: 5000, maxBuffer: 256 * 1024 });
      return verified;
    } catch { return false; }
    finally { this.pending.delete(challenge); }
  }
}

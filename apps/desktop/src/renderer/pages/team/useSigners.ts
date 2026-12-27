/** Who wrote something, by what the service writes down of it: what they sign with, as the team file has it, and neither their Role nor their Session. */
import { useMemo } from "react";
import { signers } from "../../../shared/heard";
import type { TeamMember } from "../../../shared/team";
import { useResource, useSpace } from "../../data/hooks";
import { knownName } from "../task/side";

/** `signs`: which of the team signs with an identity, by `TeamMember.id`. Empty while the file is not read. */
export function useSigners(members: readonly TeamMember[]): { signs: ReadonlyMap<string, string>; /** Null: nobody here answers to it, or several do. */ nameOf: (id: string) => string | null } {
  const { actorId } = useSpace(), file = useResource("teamFile").data, signs = useMemo(() => file ? signers(members, file) : new Map<string, string>(), [file, members]);
  return { signs, nameOf: id => {
    const written = id === actorId ? [] : file?.members.filter(one => one.actorId === id) ?? [];
    return members.find(member => member.id === signs.get(id))?.name ?? (written.length ? written.length === 1 ? written[0]!.name : null : knownName(id, actorId, members));
  } };
}

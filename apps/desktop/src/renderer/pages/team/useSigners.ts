/** Who wrote something, by what the service writes down of it: what they sign with, as the team file has it, and neither their Role nor their Session. */
import { useMemo } from "react";
import { apart, seatsOf, signedBy, signers } from "../../../shared/heard";
import { isSeatOf } from "../../../shared/steps";
import { signedName, type TeamMember } from "../../../shared/team";
import { useListIf, useSpace } from "../../data/hooks";
import type { Among } from "../../../shared/who";
import { knownName } from "../task/side";

/** `signs`: which of the team signs with an identity, by `TeamMember.id`. Empty while the file is not read. */
export function useSigners(members: readonly TeamMember[], /** Somebody is to be named: else the file is not asked for. */ wanted = true): { signs: ReadonlyMap<string, string>; /** `apart`. */ alone: ReadonlyMap<string, string>; /** As `Among.onFile`. */ onFile: Among["onFile"]; /** Null: nobody here answers to it, several do, or it is not read yet who does. */ nameOf: (id: string) => string | null } {
  const { actorId } = useSpace(), file = useListIf("teamFile", wanted).data;
  // What the one here wrote is theirs, though one of the team signs alike.
  const signs = useMemo(() => new Map(file ? [...signers(members, file)].filter(([id]) => id !== actorId) : []), [file, members, actorId]);
  const alone = useMemo(() => file ? apart(members, file) : new Map<string, string>(), [file, members]);
  const onFile = useMemo(() => file ? { identities: signedBy(members, file), members: new Set([...seatsOf(members, file).values()].map(each => each.id)) } : null, [file, members]);
  return { signs, alone, onFile, nameOf: given => {
    const id = alone.get(given) ?? given;
    const written = id === actorId ? [] : file?.members.filter(one => one.actorId === id) ?? [];
    // One that has no line in the list goes by what the page of a Task calls them: the name in the file is for the file.
    if (written.length) return members.find(member => member.id === signs.get(id))?.name ?? (written.length === 1 ? knownName(id, actorId, members, file) ?? written[0]!.name : signedName(id, members, file) ?? null);
    // An identity as it stands is no name: before the file is read it may be anybody's.
    return file || id === actorId || id.startsWith("schedule:") || members.some(member => isSeatOf(member, id)) ? knownName(id, actorId, members, file) : null;
  } };
}

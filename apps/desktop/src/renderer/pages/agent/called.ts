/** Who sent something, or did something in a chat, as the team calls them: by their row or by the team file, else as the service labels it. */
import { nameOf } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { useChatActions } from "./context";
import { personName } from "./words";

export function useCalled(): (id: string | null, label: string) => string {
  const { me } = useChatActions(), members = useResource("team").data?.members, file = useResource("teamFile").data;
  return (id, label) => (id && id !== me && label !== me ? nameOf(id, members ?? [], file) : undefined) ?? personName(label, me);
}

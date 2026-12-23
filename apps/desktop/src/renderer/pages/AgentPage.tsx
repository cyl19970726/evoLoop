import type { TeamMember } from "../../shared/team";
import { PageHead } from "../shell/PageHead";
import { sessionStates } from "../shell/state";

/** A stand-in for package C2 (canvas boards Agent, AgentWide): the conversation goes here, from `useChat(member.chat)`. */
export function AgentPage({ member }: { member: TeamMember }) {
  const state = member.state && sessionStates[member.state];
  return (
    <PageHead title={member.name}>
      {state && <><span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${state.dot}`} />{state.word}</>}
    </PageHead>
  );
}

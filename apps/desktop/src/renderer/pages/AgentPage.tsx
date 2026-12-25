/** One resident agent (canvas boards Agent, AgentWide, States): the conversation fills the page. */
import type { TeamMember } from "../../shared/team";
import { PageHead } from "../shell/PageHead";
import { Chat, Empty } from "./agent/Chat";
import { Header } from "./agent/Header";

/** `above`: what is asked and already stands elsewhere on this page: its card is not drawn a second time in the chat. */
export function AgentPage({ member, onOpenAgent, onOpenTask, taskHere, above }: { member: TeamMember; onOpenAgent: (memberId: string) => void;
  onOpenTask?: (taskId: string) => void; taskHere?: string; above?: ReadonlySet<string> }) {
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      {member.chat ? <Chat who={member} target={member.chat} head={chat => <Header name={member.name} {...chat} />} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask} taskHere={taskHere} above={above} />
        : <><PageHead title={member.name} /><Empty words={`${member.name}现在还聊不了`} /></>}
    </div>
  );
}

import { useCallback, useState } from "react";
import type { AppView } from "../../shared/bridge";
import { useResource } from "../data/hooks";
import { AgentPage } from "../pages/AgentPage";
import { DocsPage, type DocsAt } from "../pages/docs/DocsPage";
import { SchedulePage, type ScheduleAt } from "../pages/schedule/SchedulePage";
import { GoalsPage } from "../pages/GoalsPage";
import { TaskPage } from "../pages/TaskPage";
import { NewSessionPage } from "../pages/session/NewSessionPage";
import { SessionPage } from "../pages/session/SessionPage";
import { SweepTaken } from "../pages/task/Sweep";
import { TypedKeeper } from "../pages/task/Typed";
import { useSettleAsks, useSettleKept } from "../pages/task/send";
import { AbilityPage } from "../pages/team/AbilityPage";
import { HeardPage } from "../pages/team/HeardPage";
import type { Part, WorkPart } from "../pages/team/Parts";
import type { Side } from "../pages/team/Tabs";
import { SquadsPage } from "../pages/team/SquadsPage";
import { TeamPage } from "../pages/team/TeamPage";
import { WorkPage } from "../pages/team/WorkPage";
import { TodayPage } from "../pages/TodayPage";
import { places, type Place } from "./places";
import { Sidebar } from "./Sidebar";

/** Sidebar and middle. The right side opens from inside a page (a preview, a diff); the browser there comes later. */
export function Shell({ app, onAdd }: { app: AppView; onAdd: () => void }) {
  const [place, setPlace] = useState<Place>({ kind: "today" });
  const openAgent = useCallback((id: string) => setPlace({ kind: "agent", id }), []);
  /** A Task opened from another one goes back to that one first. */
  const openTask = useCallback((id: string, spread?: boolean) => setPlace(from => from.kind === "task" && from.id === id ? from : { kind: "task", id, from, spread }), []);
  const spreadTask = useCallback((id: string, spread: boolean) => setPlace(at => at.kind === "task" && at.id === id ? { ...at, spread } : at), []);
  const team = useResource("team");
  const own = useResource("ownOptions").data?.allowed === true;
  // On a Task page the page does it, knowing what is current there.
  useSettleKept(place.kind === "task" ? undefined : null);
  useSettleAsks();
  const memberAt = (id: string) => team.data?.members.find(item => item.id === id);
  // One session opened from another goes back to where the first was opened from.
  const openSession = useCallback((id: string) => setPlace(from => ({ kind: "session", id, from: from.kind === "session" ? from.from : from })), []);
  const nameOf = (at: Place): string => at.kind === "task" ? "上一个任务" : at.kind === "agent" ? memberAt(at.id)?.name ?? "今天" : at.kind === "new-session" ? "新会话" : at.kind === "session" ? "会话"
    : places.find(item => item.kind === at.kind)!.name;
  // What is opened on one side of the team is still open when one comes back to it from the other.
  const inTeam = useCallback((change: Partial<Extract<Place, { kind: "team" }>>) => setPlace(from => ({ ...from.kind === "team" ? from : { kind: "team" }, ...change })), []);
  const onSide = useCallback((side: Side) => inTeam({ side: side === "work" ? side : undefined }), [inTeam]);
  const onPart = useCallback((part: Part) => inTeam({ part: part === "today" ? undefined : part }), [inTeam]);
  const onWorkPart = useCallback((part: WorkPart) => inTeam({ heard: part === "heard" || undefined }), [inTeam]);
  const onPerson = useCallback((id: string | null) => inTeam({ person: id ?? undefined }), [inTeam]);
  const onSquad = useCallback((name: string | null) => inTeam({ squad: name ?? undefined }), [inTeam]);
  const onAbility = useCallback((key: string | null) => inTeam({ ability: key ?? undefined }), [inTeam]);
  const onTeamTask = useCallback((id: string | null) => inTeam({ task: id ?? undefined }), [inTeam]);
  const onDocs = useCallback((to: DocsAt) => setPlace(from => ({ ...from.kind === "docs" && from, ...to, kind: "docs" })), []);
  const onSchedule = useCallback((to: ScheduleAt) => setPlace({ kind: "schedule", ...to }), []);
  const page = () => {
    if (place.kind === "goals") return <GoalsPage onOpenTask={openTask} onOpenAgent={openAgent} />;
    if (place.kind === "docs") return <DocsPage at={place} onGo={onDocs} onOpenAgent={openAgent} />;
    if (place.kind === "schedule") return <SchedulePage at={place} onGo={onSchedule} onOpenAgent={openAgent} onOpenTask={openTask} />;
    if (place.kind === "team" && place.side === "work" && place.heard) return <HeardPage person={place.person ?? null} onSide={onSide} onPart={onWorkPart} onPerson={onPerson} onOpenAgent={openAgent} onToday={() => setPlace({ kind: "today" })} />;
    if (place.kind === "team" && place.side === "work") return <WorkPage task={place.task ?? null} onSide={onSide} onPart={onWorkPart} onTask={onTeamTask} onOpenAgent={openAgent} onOpenTask={openTask} onToday={() => setPlace({ kind: "today" })} />;
    if (place.kind === "team" && place.part === "squads") return <SquadsPage person={place.person ?? null} squad={place.squad ?? null} onSide={onSide} onPart={onPart} onPerson={onPerson} onSquad={onSquad} onOpenAgent={openAgent} onWork={id => inTeam({ side: "work", heard: undefined, task: id })} onToday={() => setPlace({ kind: "today" })} />;
    if (place.kind === "team" && place.part) return <AbilityPage person={place.person ?? null} ability={place.ability ?? null} onSide={onSide} onPart={onPart} onPerson={onPerson} onAbility={onAbility} onOpenAgent={openAgent} />;
    if (place.kind === "team") return <TeamPage person={place.person ?? null} onSide={onSide} onPart={onPart} onPerson={onPerson} onOpenAgent={openAgent} onOpenTask={openTask} onToday={() => setPlace({ kind: "today" })} />;
    if (place.kind === "new-session" && own) return <NewSessionPage onOpenSession={openSession} />;
    if (place.kind === "session" && own) return <SessionPage key={place.id} id={place.id} back={{ name: nameOf(place.from), go: () => setPlace(place.from) }} onOpenAgent={openAgent} onOpenTask={openTask} onOpenSession={openSession} onNew={() => setPlace({ kind: "new-session" })} />;
    if (place.kind === "task") return <TaskPage key={place.id} taskId={place.id} back={{ name: nameOf(place.from), go: () => setPlace(place.from) }} onOpenAgent={openAgent} onOpenTask={openTask}
      spread={!!place.spread} onSpread={on => spreadTask(place.id, on)} />;
    const member = place.kind === "agent" ? memberAt(place.id) : undefined;
    return member ? <AgentPage key={member.id} member={member} panel onOpenAgent={openAgent} onOpenTask={openTask} /> : <TodayPage onOpenAgent={openAgent} onOpenTask={openTask} onOpenSession={openSession} />;
  };
  return (
    <div className="flex h-full">
      <Sidebar app={app} place={place} onPlace={setPlace} onOpenSession={openSession} onAdd={onAdd} />
      <main className="flex min-w-0 flex-1 flex-col bg-background">{page()}</main>
      {/* The open page sees to its own Task. */}
      {place.kind !== "task" && <SweepTaken />}
      <TypedKeeper at={JSON.stringify(place)} />
    </div>
  );
}

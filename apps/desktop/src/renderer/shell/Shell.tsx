import { useCallback, useState } from "react";
import type { AppView } from "../../shared/bridge";
import { useResource } from "../data/hooks";
import { AgentPage } from "../pages/AgentPage";
import { TodayPage } from "../pages/TodayPage";
import type { Place } from "./places";
import { Sidebar } from "./Sidebar";

/** Sidebar and middle. The right side opens from inside a page (a preview, a diff); the browser there comes later. */
export function Shell({ app, onAdd }: { app: AppView; onAdd: () => void }) {
  const [place, setPlace] = useState<Place>({ kind: "today" });
  const openAgent = useCallback((id: string) => setPlace({ kind: "agent", id }), []);
  const team = useResource("team");
  const member = place.kind === "agent" ? team.data?.members.find(item => item.id === place.id) : undefined;
  return (
    <div className="flex h-full">
      <Sidebar app={app} place={place} onPlace={setPlace} onAdd={onAdd} />
      <main className="flex min-w-0 flex-1 flex-col bg-background">
        {member ? <AgentPage key={member.id} member={member} onOpenAgent={openAgent} /> : <TodayPage onOpenAgent={openAgent} />}
      </main>
    </div>
  );
}

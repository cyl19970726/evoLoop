import { useMemo, useState } from "react";
import { SpaceProvider, useApp } from "./data/hooks";
import { LoginPage } from "./login/LoginPage";
import { Refused } from "./shell/Refused";
import { Shell } from "./shell/Shell";
import { Unopened } from "./shell/Unopened";

export function App() {
  const app = useApp();
  const [adding, setAdding] = useState(false);
  const found = app?.spaces.find(item => item.id === app.currentId), key = JSON.stringify(found ?? null);
  // Every count that changes sends this view again; the pages are only drawn again when the project itself changed.
  const space = useMemo(() => JSON.parse(key) as typeof found | null, [key]);
  if (!app) return null;
  if (!space || adding) return <LoginPage notice={app.notice} onDone={() => setAdding(false)} onCancel={space ? () => setAdding(false) : undefined} />;
  if (app.unopened?.includes(space.id)) return <Unopened key={space.id} app={app} space={space} />;
  // A new key for each project: nothing chosen or typed in one is carried into another.
  return (
    <div className="flex h-full flex-col">
      <SpaceProvider value={space}>
        <div className="min-h-0 flex-1"><Shell key={space.id} app={app} onAdd={() => setAdding(true)} /></div>
        <Refused key={`refused:${space.id}`} />
      </SpaceProvider>
      {app.storage && <p role="alert" className="border-t border-border bg-surface px-4 py-2 text-destructive">{app.storage.message}</p>}
    </div>
  );
}

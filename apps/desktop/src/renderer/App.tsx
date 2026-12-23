import { useState } from "react";
import { SpaceProvider, useApp } from "./data/hooks";
import { LoginPage } from "./login/LoginPage";
import { Shell } from "./shell/Shell";

export function App() {
  const app = useApp();
  const [adding, setAdding] = useState(false);
  if (!app) return null;
  const space = app.spaces.find(item => item.id === app.currentId);
  if (!space || adding) return <LoginPage notice={app.notice} onDone={() => setAdding(false)} onCancel={space ? () => setAdding(false) : undefined} />;
  // A new key for each project: nothing chosen or typed in one is carried into another.
  return <SpaceProvider value={space}><Shell key={space.id} app={app} onAdd={() => setAdding(true)} /></SpaceProvider>;
}

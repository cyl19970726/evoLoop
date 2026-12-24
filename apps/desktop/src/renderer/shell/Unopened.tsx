import { useState } from "react";
import { Button, ConfirmDialog } from "@evoloop/ui";
import type { AppView, SignOut, Space } from "../../shared/bridge";
import { ask } from "../data/hooks";
import { goes } from "./Sidebar";

/** A project whose copy on this computer could not be opened: said, with the ways out. Its pages are not drawn, they would wait for ever. */
export function Unopened({ app, space }: { app: AppView; space: Space }) {
  const [state, setState] = useState<"idle" | "trying" | "failed">("idle");
  const [asked, setAsked] = useState<SignOut | null>(null);
  // Opened: the project's pages take this one's place, so what is set after that is seen by nobody.
  const again = async () => { setState("trying"); await ask("link.retry", { spaceId: space.id }); setState("failed"); };
  const logout = async (discardUnsent: boolean) => {
    const reply = await ask("account.logout", { spaceId: space.id, discardUnsent });
    if (reply.ok && !reply.value.signedOut) setAsked(reply.value);
  };
  const others = app.spaces.filter(item => item.id !== space.id);
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="window-drag h-12 flex-none" />
      <main className="flex flex-1 items-center justify-center pb-24">
        <div className="flex w-[360px] flex-col gap-4">
          <h1 className="text-heading font-semibold">打不开这个项目</h1>
          <p className="truncate text-text-secondary">{space.projectTitle} · {new URL(space.origin).host}</p>
          <p role="status" className="min-h-5 text-small text-warning empty:invisible">{state === "failed" ? "还是打不开" : ""}</p>
          <div className="flex gap-2">
            <Button variant="primary" disabled={state === "trying"} onClick={() => void again()}>{state === "trying" ? "正在打开" : "再试一次"}</Button>
            <Button variant="ghost" onClick={() => void logout(false)}>退出登录</Button>
          </div>
          {others.length > 0 && (
            <nav aria-label="别的项目" className="flex flex-col border-t border-border pt-3">
              {others.map(item => (
                <Button key={item.id} variant="ghost" className="justify-start" onClick={() => void ask("space.select", { spaceId: item.id })}>{item.projectTitle}</Button>
              ))}
            </nav>
          )}
        </div>
      </main>
      <ConfirmDialog open={asked !== null} title="退出登录？" description={asked ? goes(asked) : ""} confirmLabel={asked && (asked.unsent || asked.unreadable) ? "退出并删掉" : "一起退出"} danger
        onConfirm={() => { setAsked(null); void logout(true); }} onCancel={() => setAsked(null)} />
    </div>
  );
}

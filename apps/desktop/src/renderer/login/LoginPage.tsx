import { useState, type FormEvent } from "react";
import { Field, Input, Logo } from "@evoloop/ui";
import type { AppView, Failure } from "../../shared/bridge";
import { ask } from "../data/hooks";
import { NotDone } from "../shell/NotDone";
import { Button } from "../shell/Button";

export function LoginPage({ notice, onDone, onCancel }: { notice: AppView["notice"]; onDone: () => void; onCancel?: (() => void) | undefined }) {
  const [address, setAddress] = useState(notice?.origin ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(notice);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    const reply = await ask("account.login", { address, token });
    setBusy(false);
    if (reply.ok) { setToken(""); onDone(); } else setError(reply.error);
  };
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="window-drag h-12 flex-none" />
      <main className="flex flex-1 items-center justify-center pb-24">
        <form onSubmit={submit} className="flex w-[360px] flex-col gap-4" aria-label="登录">
          <Logo size={32} />
          <h1 className="text-heading font-semibold">登录 evoLoop</h1>
          <Field label="服务地址">{control => <Input {...control} className="h-8" value={address} onChange={event => setAddress(event.target.value)} placeholder="https://" autoFocus={!address} autoCapitalize="off" spellCheck={false} required />}</Field>
          <Field label="访问令牌">{control => <Input {...control} className="h-8" type="password" value={token} onChange={event => setToken(event.target.value)} autoFocus={!!address} autoComplete="off" required />}</Field>
          <div className="min-h-6 text-small">{error && <NotDone>{error.message}</NotDone>}</div>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" busy={busy} disabled={busy || !address.trim() || !token.trim()}>{busy ? "正在登录" : "登录"}</Button>
            {onCancel && <Button variant="ghost" onClick={onCancel}>取消</Button>}
          </div>
        </form>
      </main>
    </div>
  );
}

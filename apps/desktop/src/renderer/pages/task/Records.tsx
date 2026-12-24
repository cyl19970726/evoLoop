/** 记录: what happened, in the order it happened. */
import type { Facts } from "./model";

const result = { used: "试过，通过", failed: "试过，没通过", notUsed: "试过，还有没核到的" } as const;

export function Records({ detail, name, day }: { detail: Facts; name: (id: string) => string; day: (at: string) => string }) {
  const lines = [
    { id: detail.revision.id, at: detail.revision.createdAt, who: name(detail.revision.actorId), what: "改成现在这样", why: detail.revision.reason },
    ...(detail.deliveries ?? []).map(item => ({ id: item.id, at: item.createdAt, who: name(item.actorId), what: item.technicalResult === "passed" ? "交付了" : "交付了，检查没过", why: item.technicalEvidence })),
    ...(detail.observations ?? []).map(item => ({ id: item.id, at: item.createdAt, who: name(item.observer), what: result[item.result], why: item.reason })),
    ...(detail.closures ?? []).map(item => ({ id: item.id, at: item.createdAt, who: name(item.actorId), what: "办完了", why: item.reason })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <ol aria-label="记录" className="flex flex-col">
      {lines.map(line => (
        <li key={line.id} className="flex flex-col gap-1 border-t border-border py-3 first:border-t-0">
          <span className="flex items-baseline gap-2"><b className="font-semibold">{line.who}</b><span>{line.what}</span><span className="ml-auto flex-none text-label text-muted-foreground">{day(line.at)}</span></span>
          <p className="select-text whitespace-pre-wrap text-text-secondary">{line.why}</p>
        </li>
      ))}
    </ol>
  );
}

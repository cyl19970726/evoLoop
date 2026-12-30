/** 开工前: is it written down, and who does it and who tries it. A thing lacking has a way to have it filled in, or says nothing. */
import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ChatTarget } from "../../../shared/bridge";
import { useSettles } from "../agent/settle";
import { Reading } from "../../shell/Reading";
import { NotDone } from "../../shell/NotDone";
import { Why } from "../../shell/Why";
import type { AsksState } from "./Asks";
import { sayKey, wordingKey } from "./kept";
import { queuedWords, unwritten, type Facts } from "./model";
import type { SessionLineEntry } from "@evoloop/contracts/session-line";
import { useSay } from "./send";
import type { Current } from "../trust";
import { useWhenCurrent, type Situation } from "./held";

/** An agent that can be told something from here. */
export interface Tell { to: string; target: ChatTarget }

/**
 * `id` names this saying of this Task: left and come back, it is not said twice. `hold`: not to be pressed now, `gone` not even shown; what was
 * said already is still told.
 */
function Told({ tell, id, words, when, situation, why, children }: { tell: Tell; id: string; words: string; when: Current; situation: Situation; why?: string | null; children: ReactNode }) {
  const say = useSay(id, tell.target), settles = useSettles(), gone = when === "old";
  const { note, holding, press } = useWhenCurrent<{ how: "send" | "repeat" | "resend"; words: string }>(when, situation, ({ how, words }) => how === "repeat" ? say.repeat(words) : void (how === "resend" ? say.resend?.() : say.send(words)));
  return (
    <span ref={settles} className="flex flex-none items-center gap-2">
      {say.trouble && <NotDone className="text-label" unknown={say.unknown}>{say.trouble}</NotDone>}
      {holding && <Reading what="正在核对最新的" />}
      {note && <span role="status" className="text-label">{note}</span>}
      {say.state === "told" ? <><span role="status" className="flex items-center gap-1.5 text-label"><Check size={14} aria-hidden="true" className="text-(--role-green)" />跟{tell.to}说了</span>
        {!gone && <button type="button" disabled={holding} onClick={() => press({ how: "repeat", words })} className="h-7 rounded-md px-2.5 text-label text-text-secondary hover:bg-selected hover:text-foreground">再说一次</button>}</>
        : say.state === "waiting" ? say.resend ? <><span role="status" className="text-label">没收到回话</span>
          {!gone && <button type="button" disabled={holding} onClick={() => press({ how: "resend", words })} className="h-7 rounded-md border border-line-strong px-2.5 text-label font-semibold hover:bg-selected disabled:opacity-50">再发一次</button>}</> : <Reading what="正在发" />
          // Not to be pressed now: it stays where it is, and says why to who rests on it.
          : why ? <Why words={why}><button type="button" aria-disabled="true" className="h-7 rounded-md border border-line-strong px-2.5 text-label font-semibold opacity-50">{children}</button></Why>
          : !gone && <button type="button" disabled={say.state === "reading" || holding} onClick={() => press({ how: "send", words })} className="h-7 rounded-md border border-line-strong px-2.5 text-label font-semibold hover:bg-selected disabled:opacity-50">{children}</button>}
    </span>
  );
}

function Group({ title, rows }: { title: string; rows: Array<{ ok: boolean; words: string; end?: ReactNode }> }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-body font-semibold">{title}</h2>
      <ul className="rounded-lg border border-border bg-card">
        {rows.map((row, index) => (
          <li key={index} className="flex min-h-[46px] items-center gap-2.5 border-t border-border py-1.5 pl-3.5 pr-2.5 first:border-t-0">
            {row.ok ? <Check size={16} aria-label="有了" className="flex-none text-(--role-green)" /> : <X size={16} aria-label="还缺" className="flex-none text-text-secondary" />}
            <span className="min-w-0 flex-1">{row.words}</span>
            {row.end}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Why work cannot be set going, when what is asked of the person cannot be gone by. Not read yet, a mark turns. */
const notClear = { offline: "现在离线，接上以后才能开工", old: "没读到最新的，先不能开工" } as const;

export function Before({ situation, detail, asks, current, given, queue, owner, trier, writer, leader }: {
  situation: Situation; detail: Facts; owner: string | null; trier: string | null;
  /** Whether what is shown here is the service's latest: nothing is said of a Task that may have moved. */
  current: Current;
  /** The Task is in somebody's hands by a personal hand-off, in words; null: it is not. */
  given: string | null;
  /** The Task's place in a Session's queue, and whether that reading may be gone by. */
  queue: { trust: "fresh" | "old" | "unknown"; entry: Pick<SessionLineEntry, "state" | "suspendReason"> | null };
  /** Whether something is asked of the person about this Task: work is not set going over an unanswered question, nor before it is known. */
  asks: AsksState;
  /** Who fills in what is not written, and who sets work going; null: there is no such agent to tell. */
  writer: Tell | null; leader: Tell | null;
}) {
  const missing = unwritten(detail), conditions = detail.proposal?.acceptanceItems?.length ?? 0;
  const title = detail.task.title;
  const written = [
    ...conditions || detail.revision.acceptance.trim() ? [] : [{ ok: false, words: "还没写怎样算完成" }],
    ...missing.map(item => ({ ok: false, words: `第 ${item.number} 条没写${item.missing === "how" ? "怎么试" : "应该看到什么"}` })),
  ].map(row => ({ ...row, end: writer ? <Told key={row.words} id={sayKey(detail.task.id, detail.revision.id, `write:${row.words}`)} tell={writer} when={current} situation={situation} words={`任务“${title}”${row.words}，请补上。`}>让{writer.to}补上</Told> : undefined }));
  const who = [
    owner ? { ok: true, words: `${owner}做` } : { ok: false, words: "还没定谁做" },
    trier ? { ok: true, words: `${trier}来试` } : { ok: false, words: "还没定谁来试" },
  ];
  // Only what counts as done holds it. Who does it and who tries it the lead settles before starting, and is told to.
  const lacking = written.length, nobody = [owner ? "" : "谁做", trier ? "" : "谁来试"].filter(Boolean).join("、");
  const settle = [owner ? "" : "做的人", trier ? "" : "一个没参与做的人来试"].filter(Boolean);
  const start = nobody ? `任务“${title}”写清楚了，还没定${nobody}。请先定${settle.join("和")}，写进任务，再安排开工。` : `任务“${title}”写清楚了，请安排开工。`;
  // The page may still stand where it stood, with what is under the person's hand; what is to be pressed goes by what is true now.
  const started = detail.task.state !== "todo" || !!detail.deliveries?.length;
  // In a queue, it is not for the person to set going, unless the queue has stopped for something the lead has to look at.
  const queued = queue.trust === "fresh" ? queuedWords(queue.entry) : null;
  // Why work is not to be set going now; null: it may be, or what is in the way is said beside the button or in the lists above.
  const blocked = current === "old" ? "没读到最新的任务，先不能开工" : lacking ? null : asks === "asked" ? "先答上面问你的，再开工" : queued ? null
    : asks === "offline" || asks === "old" ? notClear[asks] : (asks === "clear" || asks === "checking") && queue.trust === "old" ? "没读到开工队伍，还不知道能不能开工" : null;
  // Setting work going also waits for the reading of what is asked of the person.
  const going: Current = current === "old" || asks !== "clear" && asks !== "checking" || queue.trust === "old" ? "old"
    : current === "checking" || asks === "checking" || queue.trust === "unknown" ? "checking" : "current";
  return (
    <div className="flex min-h-full flex-col gap-5">
      <Group title="写清楚了吗" rows={written.length ? written : [{ ok: true, words: "怎样算完成写清了" }]} />
      <Group title="谁来" rows={who} />
      {!started && <div className="mt-auto flex items-center gap-3 border-t border-border pt-3">
        {given ? <p role="status" className="flex flex-1 items-center gap-2"><span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-running" />{given}</p>
          : current !== "old" && lacking ? <p className="flex-1 text-text-secondary">还差 {lacking} 样，补齐才能开工</p>
          : current !== "old" && asks !== "asked" && queued ? <p role="status" title={queued.more} className="flex flex-1 items-center gap-2"><span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${queued.dot}`} />{queued.words}</p>
          // With nobody to tell there is no button to rest on: the reason is written.
          : blocked && !leader ? <p role="status" className="flex-1">{blocked}</p>
          : <span className="flex flex-1">{(asks === "unknown" || (asks === "clear" || asks === "checking") && queue.trust === "unknown") && <Reading />}</span>}
        {!given && leader && (blocked !== null || !lacking && asks !== "asked" && !queued?.waits) &&
          <Told id={sayKey(detail.task.id, wordingKey(detail.revision), "start")} tell={leader} words={start} when={going} why={blocked} situation={situation}>让{leader.to}开工</Told>}
      </div>}
    </div>
  );
}

import { useResource } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import { Unfinished } from "../shell/Unfinished";

/** A stand-in for package C2 (canvas board Today): it shows that the page gets real data, not how the page should look. */
export function TodayPage() {
  const { data, error } = useResource("decisions");
  const waiting = data ? [...data.sessionQuestions ?? [], ...data.items] : [];
  return (
    <>
      <PageHead title="今天">{new Date().toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "short" })}</PageHead>
      <Unfinished>今天页现在只列出等你的事，要处理请先用网页工作台。</Unfinished>
      <div className="flex-1 overflow-y-auto px-7 py-5">
        {!data && <p role="status">{error ? error.message : "正在读等你的事"}</p>}
        {data && !waiting.length && <p className="mt-3">现在没有等你的事。</p>}
        {data && <h2 className="flex items-baseline gap-2 font-semibold">等你<span className="text-label font-normal text-muted-foreground">{waiting.length} 件</span></h2>}
        <ul className="mt-3 flex flex-col gap-2">
          {waiting.map(item => (
            <li key={item.id} className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-4 py-3">
              <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-warning" />{item.title}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

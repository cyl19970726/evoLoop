import type { OutsideRoutine } from "@evoloop/contracts/routine-health";

/** What an alert of something outside says. Times are ISO strings; `title` and `keeper` are the words of the list. */
export interface OutsideAlertDetails {
  title?: string; keeper?: string; when?: OutsideRoutine["when"]; lateMinutes?: number;
  run?: "missed" | "failed" | "unseen";
  /** With `unseen` alone: what is read from the same place, which cannot be read. Nobody knows whether any of it runs. */
  ids?: string[]; titles?: string[]; keepers?: string[];
  /** The time it was due, of one that is always there: since when it is gone. When the service saw it. */
  dueAt?: string | null; foundAt?: string;
  /** When it last ran, as far as was known when this was opened. */
  lastRunAt?: string | null;
  /** It was worked out much later than it could have been seen: the service was away, or the computer slept. */
  afterwards?: true;
  /** Its program runs, and has for more than a round. */
  stillRunning?: true;
  /** Of the list, one of these: times it does not have, that it cannot be read, so many entries with a mistake. */
  notListed?: string[]; unreadable?: true; wrong?: number;
  /** `visible`: all of it was seen again; `unlisted`: it is not on the list any more; `fits`: the list is in order again. The others: how it was seen to go. */
  ended?: "ran" | "seen" | "running" | "visible" | "unlisted" | "fits";
}

export function outsideText(kind: "outside_schedule" | "outside_list", event: "opened" | "resolved", details: OutsideAlertDetails, at: { openedAt: string; resolvedAt: string | null; lasted: string }): string {
  const { ended, when, dueAt, afterwards } = details, title = `“${details.title ?? "没写名字的一样"}”`, keeper = `归${details.keeper ?? "没写是谁"}管。`;
  const span = `共 ${at.lasted}（${at.openedAt} 至 ${at.resolvedAt}）`;
  if (kind === "outside_list") {
    if (event === "resolved") return `【evoLoop 恢复】${details.notListed ? `铃叫到的 ${details.notListed.join("、")} 跟服务外面定时的清单对上了` : `服务外面定时的清单${details.unreadable ? "又读得懂了" : "里写错的改好了"}`}，${span}。`;
    return details.unreadable ? `【evoLoop 告警】服务外面定时的清单读不懂了（${at.openedAt} 发现）。改好以前，清单上的活都没人看着，漏了也不会叫。归统筹管。`
      : details.wrong ? `【evoLoop 告警】服务外面定时的清单里有 ${details.wrong} 样写错了（${at.openedAt} 发现）。改好以前，这几样没人看着，漏了也不会叫；别的照看。第几条、错在哪条规矩，写在服务日志里。归统筹管。`
      : `【evoLoop 告警】服务外面定时的清单没跟上：铃叫到了清单上没有的时刻 ${details.notListed?.join("、")}（${at.openedAt} 发现）。多半是时刻改了，请把清单改成一样。改好以前，同一类没叫到的只写“不知道”，不报漏。归统筹管。`;
  }
  if (details.run === "unseen") {
    const all = details.titles ?? [], names = all.map(name => `“${name}”`).join("、"), several = all.length > 1;
    if (event === "resolved") return ended === "unlisted" ? `【evoLoop 更新】${names}不在清单上了，这一条到此结束。这不是说看到了。` : `【evoLoop 更新】${names}又看得到了，${span}。跑得好不好另说：不好会另发一条。`;
    return `【evoLoop 告警】看不到了，不知道${several ? "它们" : "它"}跑没跑：${names}${several ? `，共 ${all.length} 样，读的是同一个地方` : ""}（${details.foundAt} 发现）。文件没了、没装上、系统的定时不回话，都会这样。归${details.keepers?.join("、") || "没写是谁"}管。`;
  }
  if (event === "resolved") return ended === "unlisted" ? `【evoLoop 更新】${title}不在清单上了，这一条到此结束。这不是说它好了。`
    : `【evoLoop 恢复】${title}${ended === "running" ? "的程序又在了" : ended === "seen" ? "又动了，成没成看不出来" : "又跑成了"}，${span}。`;
  const every = when?.kind === "interval" ? `每 ${when.everyMinutes} 分钟一次，` : "", later = afterwards ? "当时没看到，这是后来补算的。" : "";
  if (details.run === "failed") return `【evoLoop 告警】${title}没跑成：${dueAt} 那一次，${details.foundAt} 发现。${later}${keeper}`;
  if (when?.kind === "always") return `【evoLoop 告警】${title}的程序不在了：从 ${dueAt} 起，${details.foundAt} 发现。${keeper}`;
  return `【evoLoop 告警】${title}该跑没跑：${every}${dueAt} 那一次过了 ${details.lateMinutes} 分钟还没有结果，${details.foundAt} 发现。${details.stillRunning ? "它的程序还在跑，可能卡住了。" : ""}${later}${keeper}`;
}

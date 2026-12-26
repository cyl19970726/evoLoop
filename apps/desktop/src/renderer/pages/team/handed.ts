/** What one line of 协作 says: what is waited for, and how long. */
import type { Item } from "../../../shared/steps";
import { duration } from "../agent/rows";

const minute = 60_000;
/** To the minute; from a day on, in days. */
export function waitedFor(ms: number): string {
  if (ms < minute) return "不到 1 分钟";
  return ms < 24 * 60 * minute ? duration(Math.floor(ms / minute) * minute) : `${Math.floor(ms / (24 * 60 * minute))} 天`;
}

const held = { ended: "等的那件结束了", basis: "等依据复核", reworded: "改过了，等重派", quota: "额度用完了", refresh: "等刷新", release: "等发布", migration: "等迁移", config_restart: "等改配置并重启" } as const;
/** `it`: how the one it waits for is called there. `titleOf`: the Task it waits for, where the service gives no title. `late`: it waits too long. */
export function waitWords(item: Item, it: string, titleOf: (id: string) => string | undefined, late: boolean): string {
  const { waits, task } = item;
  if (item.stop) return "停住了";
  if (item.yours) return item.asked ? "等你定" : item.step === "试" ? "等你试" : waits === "use" ? "等你去用" : "等你定";
  if (task) {
    const title = task.title ?? titleOf(task.id), name = title ? `“${title}”` : "另一件任务";
    return task.over === "cancelled" ? `${name}取消了` : task.over === "done" ? `${name}关了，没办成` : `等${name}`;
  }
  if (item.going && waits !== "try") return item.back ? "退回重改" : "正在做";
  switch (waits) {
    case "assign": return item.step === "写清" ? "还没派人" : "等派人";
    case "take": return `等${it}接`;
    case "turn": return item.place ? `排在第 ${item.place} 个` : item.step === "写清" ? `等${it}开工` : `在${it}手上`;
    case "unsure": return "说不准做没做完";
    case "hand": return "跑完没交";
    case "again": return item.back ? "退回重改" : item.why === "unsound" ? "检查没过，等重交" : "没做成，等重做";
    case "try": return item.going ? "正在试" : `等${it}试`;
    case "release": return "试过了，等上线";
    case "close": return "试过了，等关掉";
    case "use": return !item.since ? "还没约谁用" : late ? "过了说好的那天" : "还没到说好的那天";
    case "check": return `等${it}核对`;
    case "answer": return `等${it}回答`;
    default: return item.why && item.why !== "unsound" ? held[item.why] : "停在队里";
  }
}

// The one reading behind the client's 目标与任务 page: `GET /api/projects/:projectId/goal-map` (docs/architecture/goal-map.md).
// The service says where each Task stands; the pages do not work it out again. Read-only.
import type { StageStatus } from "./stage-projection.js";

export { stageProjectionQuerySchema as goalMapQuerySchema } from "./stage-projection.js";

/** 停在哪。一个任务只在一处。 */
export type TaskPlace =
  | "waiting_you" | "waiting_other" | "rework" | "doing" | "not_started"
  /** 交了，还没真用过（含关了但没有真用记录的旧任务）。 */
  | "handed_over"
  /** 有一条好的、仍算数的真用记录。页面的实心绿只给这一种。 */
  | "used"
  | "cancelled";

export interface GoalMapTask {
  id: string;
  title: string;
  /** 经阶段推出；没归属是 null。 */
  goalId: string | null;
  stageId: string | null;
  place: TaskPlace;
  /** 从什么时候起停在这里；说不出就 null，页面不写时间。 */
  since: string | null;
  /** 等谁，给人看的名字；null：说不出是谁，或者没有人接着做。 */
  waitingOn: string | null;
  /** 等的是另一件任务时。 */
  waitingTaskId: string | null;
  /** 职责 id。 */
  owner: string | null;
  /** 等的就是现在登录的这个人。 */
  forYou: boolean;
  /** `forYou` 时，要他做的是验收（`accept`）还是去真用（`use`）；是别的事（回答、给意见、关闭、交接）或没在等他是 null。旧服务没有这一格。 */
  forYouTo?: "accept" | "use" | null;
  /** 任务是否已经关闭。`handed_over` 里用它分开“还开着、在等人用”和“关了但没有真用记录”。 */
  closed: boolean;
  /** `handed_over` 且还开着、约了人时，约定的真用时间；其他情况 null。 */
  useDueAt: string | null;
  /** 现在做这件事的会话（队伍行或指派给的那个），页面拿它开对话、认出是谁在做；没有是 null。 */
  sessionId: string | null;
  /**
   * 这件活算在哪个会话名下；认不出是空。当前交付是一次执行跑出来的，算那次执行的会话；别的情况算派给的会话，派工收回了就谁都不算。
   * 任务关了也留着；派了一直没确认接手的，任务一结束服务就收回派工，也是空。旧版服务没有这一格，没有就别数；有这一格时，空的那些谁都没算上，数出来可能偏少。
   */
  workSessionId?: string | null;
  /**
   * 现在有没有人在做：执行在跑、派给的会话正在为它跑一轮（没收到回音的也算，可能还在跑），或者使用者自己开的会话拿着它。`doing` 而这里是 false：
   * 开了工，现在没人在做（被停下、没派人、派了没接、排着队、跑完没交）。派给外面、对方已接手的不给这一格：这里看不见。没有这一格
   * （旧版服务也没有）不能当成没人在做；`place` 不是 `doing` 时，false 也不说明没人在做（比如真人接了手）。
   */
  working?: boolean;
  /**
   * 开了工，现在没人在做，也没有人退回过它，因为什么：`broke` 是跑断了或被停下，`check` 是交了、检查没过，`redo` 是要重做、说不上为什么，`nobody` 是还没派给谁，
   * `merged` 和 `stuck` 是使用者自己开的会话留给统筹的：PR 合了、任务还没交付好，或者会话做不下去；这两种的 `since` 是留给统筹的那一刻。
   * 只在 `doing` 里、`working` 不是 true 时给；旧版服务没有这一格，它把断了的、检查没过的都算在 `rework` 里。有人退回过的一律是 `rework`，退回以后重做又断了也是。
   */
  again?: "broke" | "check" | "redo" | "nobody" | "merged" | "stuck";
  /** 最近一次看过当前交付、记了结论的是谁，什么时候；`name` 是 null：查不到名字。没有交付、没人看过是 null。旧版服务没有这一格。 */
  checkedBy?: { id: string; name: string | null; at: string } | null;
  /** 当前交付指向的 PR 链接；交付不是 PR 或还没有交付是 null。是否已合并这里不说。 */
  pullRequest: string | null;
  /** 先要办完的任务 id；没有是空的。旧版服务没有这个字段。 */
  dependsOn?: string[];
}

export interface GoalMapStage {
  id: string;
  goalId: string;
  /** 阶段短名；没登记取交付物第一行。 */
  name: string;
  dueOn: string | null;
  status: StageStatus;
  statusLabel: string;
  /** 这个目标“现在在这”的一站：已接受、没回看里到期最早的。每个目标最多一个。 */
  current: boolean;
  /** 等回看（到期了，或者里面的任务都关了；`stageAwaitsReview`），且现在登录的这个人能做回看。 */
  reviewForYou: boolean;
}

export interface GoalMapGoal {
  id: string;
  /** 目标全文。页面取第一行当标题。 */
  outcome: string;
  /** 目标要看的业务数；现在没有地方登记，一律 null。 */
  measure: null;
}

export interface GoalMap {
  asOf: string;
  /** 按 `timeZone` 算的今天（YYYY-MM-DD），过期几天以它为准。 */
  today: string;
  timeZone: string;
  goals: GoalMapGoal[];
  /** 按到期日排，没有到期日的在后。 */
  stages: GoalMapStage[];
  /** 全部任务，含已关闭和已取消的。 */
  tasks: GoalMapTask[];
  /** 任务超过一次能给的上限时为 true：此时页面不能把这里的数当总数。 */
  truncated: boolean;
}

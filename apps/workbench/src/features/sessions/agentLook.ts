// How one agent is drawn wherever the workbench shows it (the inner rail, 统筹安排, its own page, a task, 今天): the duty's colour, the figure for the kind
// of work, the layer's shape and the state dot at the avatar's corner, plus the two-character state chip. One place, so the three pages cannot disagree about the same agent.
// A state that was not read, or one the three marks do not cover (暂停, 不可用, 状态待核对), gets no mark: it is never drawn as 空闲.
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import type { AgentPresence, AvatarShape, IconName, StateTone } from "@evoloop/ui";
import type { DutyTone, ToneOfDuty } from "../../shared/duties";
import { dutyGlyph } from "../../shared/dutyGlyph";
import { isLeaderSession } from "./arrangementModel";
import { sessionClass, type SessionClass } from "./sessionDirectoryPresentation";
import type { AgentStatusKind } from "./sessionStatusPresentation";

export interface AgentLook {
  layer: SessionClass;
  /** The duty's colour; undefined while the duties are not read (the avatar is then grey: it claims no duty's colour). */
  tone: DutyTone | undefined;
  /** System-layer agents sit on a rounded square, the others on a circle. */
  shape: AvatarShape;
  /** The figure in the avatar: what kind of work the agent's duty does, read from the duty the agent itself carries (shared/dutyGlyph.ts). */
  glyph: IconName;
}

export function agentLook(session: Pick<ObservedSession, "roles" | "title">, toneOf: ToneOfDuty): AgentLook {
  const layer = sessionClass(session as ObservedSession);
  const role = session.roles[0];
  return {
    layer,
    tone: isLeaderSession(session) ? "ink" : toneOf(role?.id),
    shape: layer === "system" ? "square" : "circle",
    glyph: isLeaderSession(session) ? "leader" : dutyGlyph(role),
  };
}

const marks: Partial<Record<AgentStatusKind, AgentPresence>> = { working: "running", replying: "running", waiting: "waiting", idle: "idle" };
/** The mark at the avatar's corner for a judged state; undefined when the state is none of 运行中, 等你, 空闲. */
export const presenceOf = (kind: AgentStatusKind): AgentPresence | undefined => marks[kind];

export interface StateChip { tone: StateTone; label: string; live: boolean }
const chips: Record<AgentStatusKind, StateChip> = {
  working: { tone: "running", label: "运行中", live: true },
  replying: { tone: "running", label: "运行中", live: true },
  waiting: { tone: "waiting", label: "等你", live: false },
  idle: { tone: "idle", label: "空闲", live: false },
  held: { tone: "blocked", label: "已暂停", live: false },
  unusable: { tone: "blocked", label: "不可用", live: false },
  lifecycle: { tone: "blocked", label: "未就绪", live: false },
  unread: { tone: "idle", label: "未读到", live: false },
  unverified: { tone: "idle", label: "待核对", live: false },
};
/** The short state chip (two or three characters) for a judged state; the full sentence stays where the page already writes it. */
export const stateChipOf = (kind: AgentStatusKind): StateChip => chips[kind];

/** The three groups of 现在的状态: what runs, what waits for the reader, what is free; everything else is counted apart and named, never as free. */
export type PresenceGroup = "running" | "waiting" | "idle" | "other";
export const presenceGroupOf = (kind: AgentStatusKind): PresenceGroup => { const mark = presenceOf(kind); return mark && mark !== "stopped" ? mark : "other"; };

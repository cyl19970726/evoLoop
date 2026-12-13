// How a group is drawn wherever it appears (团队, 群名册, the group's agent page): a chat tile in its channel's colour with the state dot, the
// channel in its colour, 服务对象 as a quiet outlined chip (colour is kept for state and identity), and the state as a dot and a word.
import type { MessageGroup, MessageGroupAudience } from "@evoloop/contracts/message-groups";
import type { CSSProperties } from "react";
import { Chip, Icon, IconTile, cn, toneColor, type Tone } from "@evoloop/ui";
import { currentNames } from "../../shared/actorNames";
import { audienceIcon, audienceText, channelText, channelTone, groupWordText, groupWordTone, type GroupWord } from "./groupModel";

/** A state dot in any tone (the shared StatusDot speaks only the four run states; 真人接管 and 试运行 have colours of their own). */
export function Dot({ tone, size = 7, label }: { tone: Tone; size?: number; label?: string }) {
  return <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-tone={tone}
    className="tone-fill inline-block shrink-0 rounded-full" style={{ "--tone": toneColor(tone), width: size, height: size } as CSSProperties} />;
}

export function GroupAvatar({ group, word, size = 28 }: { group: Pick<MessageGroup, "provider" | "label">; word: GroupWord; size?: 28 | 32 | 36 }) {
  return <span className="relative inline-flex shrink-0" data-group-avatar={word}>
    <IconTile icon={<Icon name="message" size={size === 28 ? 16 : 18} />} tone={channelTone(group.provider)} size={size} />
    <span className="ground-ring absolute -bottom-0.5 -right-0.5 inline-flex rounded-full"><Dot tone={groupWordTone[word]} size={8} label={`${group.label}：${groupWordText[word]}`} /></span>
  </span>;
}

export function ChannelMark({ provider, kind, className }: { provider: string; kind?: "group" | "private"; className?: string }) {
  return <span className={cn("inline-flex shrink-0 items-center gap-1 text-caption font-medium", className)} data-group-channel={provider}>
    <Chip tone={channelTone(provider)} icon={<Icon name="message" size={16} />} className="min-h-0 bg-transparent px-0">{channelText(provider)}{kind ? ` · ${kind === "group" ? "群聊" : "私聊"}` : ""}</Chip>
  </span>;
}

export function AudienceChip({ audience }: { audience: MessageGroupAudience }) {
  return <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-line-strong px-2 text-caption text-text-secondary" data-group-audience={audience}>
    <Icon name={audienceIcon[audience]} size={14} />{audienceText[audience]}
  </span>;
}

export function GroupState({ word, className }: { word: GroupWord; className?: string }) {
  if (word === "you") return <span className={cn("inline-flex w-fit rounded-full bg-warning/20 px-2 text-caption font-semibold text-warning", className)} data-group-state={word}>等你</span>;
  const text = word === "stop" ? "text-destructive" : word === "on" ? "text-running" : word === "pause" ? "text-muted-foreground" : "text-text-secondary";
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-caption font-medium", text, className)} data-group-state={word}>
    <Dot tone={groupWordTone[word]} />{groupWordText[word]}</span>;
}

/** 本群负责人 in a narrow cell: the name is cut, （你） stays (the full name on hover). */
export function OwnerCell({ actorId, readerId }: { actorId: string; readerId: string }) {
  const name = currentNames().labels.get(actorId) ?? actorId;
  const mine = actorId === readerId;
  return <span role="cell" className="flex min-w-0 text-small text-text-secondary" title={ownerText(actorId, readerId)}>
    <span className="truncate">{mine && name === actorId ? "你" : name}</span>{mine && name !== actorId && <span className="shrink-0">（你）</span>}</span>;
}

/** 本群负责人 as the reader knows them: their registered name, with （你） for the reader. */
export function ownerText(actorId: string, readerId: string): string {
  const name = currentNames().labels.get(actorId) ?? null;
  if (actorId === readerId) return name ? `${name}（你）` : "你";
  return name ?? actorId;
}

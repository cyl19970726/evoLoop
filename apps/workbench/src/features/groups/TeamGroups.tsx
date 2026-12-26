// 团队's view of the groups (canvas board TeamGroups): a group in trouble is listed among 出了状况的 with everyone else's trouble, 等你 first; the
// duty that serves the groups opens to three bars (by state, by 服务对象, by channel), the groups in trouble, and one line for the rest with the
// way to 群名册. Up to eight groups are simply all listed.
import * as React from "react";
import { StackedBar, cn } from "@evoloop/ui";
import { href } from "../../shared/routes";
import { withReturn, hereOrigin } from "../../shared/returnLink";
import { pageLink, pageMuted } from "../../shared/ui/pageBlocks";
import { AudienceChip, ChannelMark, GroupAvatar, GroupState } from "./GroupParts";
import {
  audienceText, audiences, channelText, channelTone, clock, countGroups, flagSentence, groupLine, groupSessionKey, groupWordText, groupWordTone, groupWords,
  quietLine, readGroup, type GroupReading,
} from "./groupModel";
import { useRoster } from "./groupReads";

const listAllUpTo = 8;

export interface TeamGroups {
  /** The groups read, null while the roster is not read or the service has none. */
  readings: GroupReading[] | null;
  /** The roster could not be read at all: what is flagged is not known, which is not the same as nothing. */
  unread: boolean;
  /** The group a session serves, by its directory key (`owned:{id}`). */
  bySession: ReadonlyMap<string, GroupReading>;
  flagged: GroupReading[];
  reread(): void;
}

export function useTeamGroups(projectId: string, now: number): TeamGroups {
  const roster = useRoster(projectId);
  return React.useMemo(() => {
    const readings = roster.data ? roster.data.items.map(group => readGroup(group, now)) : null;
    const bySession = new Map((readings ?? []).map(reading => [groupSessionKey(reading.group), reading]));
    return { readings, bySession, flagged: readings ? countGroups(readings).flagged : [], unread: roster.isError && roster.data === undefined, reread: () => void roster.refetch() };
    // `now` moves every render; the readings follow the roster and the minute.
  }, [roster.data, roster.isError, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
}

export const groupHref = (projectId: string, reading: GroupReading, actorId: string, title?: string) =>
  withReturn(`${href(projectId, "sessions")}?${new URLSearchParams({ session: groupSessionKey(reading.group) })}`, { ...hereOrigin(actorId), title: title ?? null });
export const rosterHref = (projectId: string) => href(projectId, "groups");

/** The rows 出了状况的 adds for groups: 等你 in the amber band with the decisions, 真人接管 and 停住了 among the other exceptions. */
export function TeamGroupFlags({ projectId, readerId, flagged, now, row, tone }: { projectId: string; readerId: string; flagged: readonly GroupReading[]; now: number;
  row: string; tone: "asked" | "other" }) {
  const shown = flagged.filter(reading => tone === "asked" ? reading.word === "you" : reading.word !== "you");
  return <>{shown.map(reading => { const sentence = flagSentence(reading, now, readerId);
    return <div key={reading.group.id} className={cn(row, tone === "asked" ? "border-warning/30" : "border-border")} data-team-group-flag={reading.word}>
      <span><GroupState word={reading.word} /></span>
      <a href={groupHref(projectId, reading, readerId, "团队")} className="flex min-w-0 items-center gap-2.5 font-medium text-foreground no-underline hover:underline">
        <GroupAvatar group={reading.group} word={reading.word} /><span className="min-w-0 truncate">{reading.group.label}</span></a>
      <span className="min-w-0 text-small text-text-secondary [overflow-wrap:anywhere]"><span className="text-foreground">{sentence.lead}</span>{sentence.rest}</span>
      <a className={cn(pageLink, "whitespace-nowrap font-medium")} href={groupHref(projectId, reading, readerId, "团队")}>{reading.word === "you" ? "去决定" : "看这个群"}</a>
    </div>; })}</>;
}

/** What a duty's row says in place of its people when it serves groups: 36 个群 · 33 个在岗. */
export function groupDutyLine(readings: readonly GroupReading[]): string {
  const counts = countGroups(readings);
  const flagged = groupWords.filter(word => word !== "on" && counts.words[word]).map(word => `${counts.words[word]} 个${groupWordText[word]}`);
  return `${counts.total} 个群 · ${counts.words.on === counts.total ? "都在岗" : [counts.words.on ? `${counts.words.on} 个在岗` : "", ...flagged].filter(Boolean).join("，")}`;
}

const groupRow = "grid min-w-0 grid-cols-1 items-center gap-x-5 gap-y-1.5 border-t border-border px-4 py-3 compact:grid-cols-[230px_minmax(0,1fr)_118px_150px] compact:pl-14";

/** The groups of one duty, opened under its row. `usage` draws a session's use today as the people rows do. */
export function TeamGroupBlock({ projectId, readerId, readings, now, usage }: { projectId: string; readerId: string; readings: readonly GroupReading[]; now: number;
  usage(sessionKey: string): React.ReactNode }) {
  const counts = countGroups(readings);
  const all = readings.length <= listAllUpTo;
  const listed = all ? [...counts.flagged, ...readings.filter(reading => !counts.flagged.includes(reading))] : counts.flagged;
  const quiet = readings.filter(reading => !listed.includes(reading));
  return <div data-team-groups={readings.length}>
    <div className="grid min-w-0 grid-cols-1 gap-x-8 gap-y-4 border-t border-border px-4 py-4 compact:grid-cols-[1.4fr_1.2fr_0.8fr] compact:pl-14 compact:pr-4.5" data-team-group-bars="">
      <div className="flex min-w-0 flex-col gap-2"><span className={pageMuted}>{counts.total} 个群，按状态</span>
        <StackedBar legend label={`${counts.total} 个群，按状态`} segments={groupWords.filter(word => counts.words[word]).map(word => ({ value: counts.words[word], tone: groupWordTone[word], label: groupWordText[word] }))} /></div>
      <div className="flex min-w-0 flex-col gap-2"><span className={pageMuted}>按服务对象</span>
        <StackedBar legend label="按服务对象" segments={audiences.filter(audience => counts.audiences[audience]).map(audience => ({ value: counts.audiences[audience], tone: "idle" as const, label: audienceText[audience] }))} /></div>
      <div className="flex min-w-0 flex-col gap-2"><span className={pageMuted}>按渠道</span>
        <StackedBar legend label="按渠道" segments={counts.channels.map(channel => ({ value: channel.count, tone: channelTone(channel.provider), label: channelText(channel.provider) }))} /></div>
    </div>
    {listed.map(reading => { const line = groupLine(reading, now, readerId);
      return <div key={reading.group.id} className={groupRow} data-team-group={reading.group.label} data-state={reading.word}>
        <a href={groupHref(projectId, reading, readerId, "团队")} className="flex min-w-0 items-center gap-2.5 text-foreground no-underline hover:underline">
          <GroupAvatar group={reading.group} word={reading.word} />
          <span className="flex min-w-0 flex-col"><span className="truncate font-medium">{reading.group.label}</span>
            <GroupState word={reading.word} className={reading.word === "you" ? "mt-0.5" : undefined} /></span>
        </a>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-text-secondary">
          <ChannelMark provider={reading.group.provider} /><AudienceChip audience={reading.group.audience} />
          {line && <span className="min-w-0 [overflow-wrap:anywhere]">{line}</span>}</span>
        <span className="text-caption text-muted-foreground tabular-nums">上次回 <span className="text-text-secondary">{clock(reading.group.health?.lastReplyAt, now)}</span></span>
        <span>{usage(groupSessionKey(reading.group))}</span>
      </div>; })}
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-3 compact:pl-14 compact:pr-4.5">
      {quiet.length > 0 && <span className="flex shrink-0 items-center pl-0.5" aria-hidden="true">{quiet.slice(0, 5).map(reading =>
        <span key={reading.group.id} className="-ml-2 first:ml-0"><GroupAvatar group={reading.group} word={reading.word} /></span>)}</span>}
      <span className="min-w-0 flex-1 text-small text-text-secondary">{quiet.length ? quietLine(quiet) : `${counts.total} 个群都在上面。`}</span>
      <a href={rosterHref(projectId)} className={cn(pageLink, "whitespace-nowrap text-label font-medium")} data-team-roster-link="">{all ? "群名册 →" : `全部 ${counts.total} 个群 →`}</a>
    </div>
  </div>;
}

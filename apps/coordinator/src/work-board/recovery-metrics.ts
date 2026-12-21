import type { WorkBoardRecoveryBlocking, WorkBoardRecoveryEpisode } from "@evoloop/contracts/work-board";

type Span = { start: number; end: number };
const spanOrder = (a: Span, b: Span) => a.start - b.start || a.end - b.end;
const iso = (ms: number) => new Date(ms).toISOString();

function mergeSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of spans.sort(spanOrder)) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

/** Compute only the time supported by the paired recovery evidence, intersected with the requested window. */
export function computeRecoveryBlocking(
  episodes: WorkBoardRecoveryEpisode[], from: string, observedThrough: string, truncated: boolean,
): WorkBoardRecoveryBlocking {
  const windowStart = Date.parse(from), windowEnd = Date.parse(observedThrough);
  const missingStarts: WorkBoardRecoveryBlocking["missingStarts"] = [];
  const missingEnds: WorkBoardRecoveryBlocking["missingEnds"] = [];
  const intervals: WorkBoardRecoveryBlocking["intervals"] = [];
  const bySession = new Map<string, { roleTitle: string | null; spans: Span[] }>();
  for (const episode of episodes) {
    const recoveryAt = episode.recovery ? Date.parse(episode.recovery.at) : Infinity;
    const closedAt = episode.closure?.at ? Date.parse(episode.closure.at) : Infinity;
    const endpoint = Math.min(recoveryAt, closedAt);
    if (closedAt <= windowStart) continue;
    // A closed Session without an end we can prove must not appear to be waiting now.
    if (episode.closure && endpoint === Infinity) {
      missingEnds.push(episode);
      if (!episode.start) missingStarts.push(episode);
      continue;
    }
    if (!episode.start) {
      missingStarts.push(episode);
      continue;
    }
    const start = Math.max(windowStart, Date.parse(episode.start.at));
    const end = Math.min(windowEnd, endpoint);
    if (start >= end) continue;
    intervals.push({ ...episode, start: episode.start, from: iso(start), to: iso(end), seconds: (end - start) / 1000,
      waitingAtEnd: endpoint > windowEnd });
    const session = bySession.get(episode.sessionId) ?? { roleTitle: episode.roleTitle, spans: [] };
    session.spans.push({ start, end });
    bySession.set(episode.sessionId, session);
  }
  intervals.sort((a, b) => a.from.localeCompare(b.from) || a.sessionId.localeCompare(b.sessionId));

  const all: Array<Span & { sessionId: string }> = [];
  const changes = new Map<number, number>();
  let sessionMs = 0;
  const sessions = [...bySession].sort(([a], [b]) => a.localeCompare(b)).map(([sessionId, session]) => {
    let ms = 0;
    for (const span of mergeSpans(session.spans)) {
      ms += span.end - span.start;
      all.push({ ...span, sessionId });
      changes.set(span.start, (changes.get(span.start) ?? 0) + 1);
      changes.set(span.end, (changes.get(span.end) ?? 0) - 1);
    }
    sessionMs += ms;
    return { sessionId, roleTitle: session.roleTitle, blockedSeconds: ms / 1000 };
  });
  let active = 0, peakSessions = 0;
  for (const [, change] of [...changes].sort(([a], [b]) => a - b)) {
    active += change;
    peakSessions = Math.max(peakSessions, active);
  }

  const incidents: Array<Span & { sessionIds: Set<string> }> = [];
  for (const span of all.sort(spanOrder)) {
    const previous = incidents.at(-1);
    if (previous && span.start <= previous.end) {
      previous.end = Math.max(previous.end, span.end);
      previous.sessionIds.add(span.sessionId);
    } else incidents.push({ start: span.start, end: span.end, sessionIds: new Set([span.sessionId]) });
  }
  let unionMs = 0;
  let longest: WorkBoardRecoveryBlocking["longest"] = null;
  for (const incident of incidents) {
    const ms = incident.end - incident.start;
    unionMs += ms;
    if (!longest || ms / 1000 > longest.seconds)
      longest = { from: iso(incident.start), to: iso(incident.end), seconds: ms / 1000, sessionIds: [...incident.sessionIds].sort() };
  }
  const noSupportedTime = !intervals.length && (missingStarts.length > 0 || missingEnds.length > 0 || truncated);
  return { observedThrough, truncated, intervals, missingStarts, missingEnds, sessions, longest,
    sessionSeconds: noSupportedTime ? null : sessionMs / 1000,
    unionSeconds: noSupportedTime ? null : unionMs / 1000,
    peakSessions: noSupportedTime ? null : peakSessions };
}

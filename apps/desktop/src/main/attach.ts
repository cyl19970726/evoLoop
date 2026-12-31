/**
 * A picture or file goes up to the Session that holds the seat now (docs/architecture/agent-seats.md, 带图和文件); the words name it when they
 * are sent. The page holds the bytes and says which seat.
 */
import type { SeatDetail } from "@evoloop/contracts/seats";
import type { SessionMediaRecord } from "@evoloop/contracts/session-media";
import { fitName, type Attached } from "../shared/attach";
import { projectPath, ServiceError, type Api } from "./api";

/** 20 MB is some 27 MB as text: longer than words take. */
const uploadMs = 120_000;
export interface Upload { name: string; mediaType?: string | undefined; bytes: Uint8Array }

/** The Session that holds the seat now, as the service has it. */
export async function sessionOfSeat(api: Api, projectId: string, seatId: string): Promise<string | null> {
  const { seat } = await api.read<SeatDetail>(projectPath(projectId, `/seats/${seatId}?limit=1`));
  return seat.current?.sessionId ?? null;
}

export async function uploadToSeat(api: Api, projectId: string, seatId: string, file: Upload): Promise<Attached> {
  const sessionId = await sessionOfSeat(api, projectId, seatId);
  if (!sessionId) throw new ServiceError(409, "SEAT_NO_SESSION", "它现在没有主会话，图和文件没有地方放。");
  const made = await api.write<SessionMediaRecord>(projectPath(projectId, `/sessions/${sessionId}/attachments`),
    { name: fitName(file.name), ...file.mediaType ? { mediaType: file.mediaType } : {}, dataBase64: Buffer.from(file.bytes).toString("base64") }, uploadMs);
  return { mediaId: made.id, sessionId: made.sessionId, kind: made.kind, name: made.name, byteSize: made.byteSize, width: made.width, height: made.height };
}

/** One for the first words of a session that is not there yet. */
export async function uploadFirst(api: Api, projectId: string, file: Upload): Promise<Attached> {
  const made = await api.write<Omit<SessionMediaRecord, "sessionId">>(projectPath(projectId, "/own-sessions/attachments"),
    { name: fitName(file.name), ...file.mediaType ? { mediaType: file.mediaType } : {}, dataBase64: Buffer.from(file.bytes).toString("base64") }, uploadMs);
  return { mediaId: made.id, sessionId: "", kind: made.kind, name: made.name, byteSize: made.byteSize, width: made.width, height: made.height };
}

/** What one seat is given goes up one after the other, in the order it was asked: an engine reads pictures in the order they were uploaded. */
export function inTurn(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  const last = new Map<string, Promise<unknown>>();
  return (key, work) => {
    const next = (last.get(key) ?? Promise.resolve()).then(work);
    last.set(key, next.catch(() => undefined));
    return next;
  };
}

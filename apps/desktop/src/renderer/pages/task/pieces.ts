/**
 * What a hand-in of several pieces holds, each under the name to show. A hand-in of one thing has none of this, and the page says of it what it
 * always did. The main piece has no name of its own: it is the wanted one of its kind that no other piece claims, else what its address says.
 */
import type { TaskDetail } from "@evoloop/contracts";
import { parseArtifactReference, type ArtifactReference } from "@evoloop/contracts/artifact-reference";
import { pullRequestNumberOf, type PullRequestStatus, type PullRequestsView } from "@evoloop/contracts/pull-requests";
import { partWords, type PartKind, type TaskPart } from "@evoloop/contracts/task-parts";
import { addressIn, repository } from "./side";

type Delivery = NonNullable<TaskDetail["deliveries"]>[number];
type Held = Pick<Delivery, "artifactRef" | "artifactRevision" | "projectId">;

export function referenceOf(held: Held): ArtifactReference | null {
  try { return parseArtifactReference(held.artifactRef, held.artifactRevision, held.projectId, false); }
  catch { return null; }
}

/** `unread`: it was asked after and how it stands now was not had. */
type PullState = "open" | "merged" | "closed" | "unread";

/**
 * What was read of a pull request. Null: nothing of it yet. The service reads by number in this Project's repository, and the hand-in may name
 * another's. Of a read that failed only what cannot change since is still said of how it stands: merged.
 */
export function readOf(pulls: readonly PullRequestStatus[], pull: { number: number; url: string | null }): { title: string | null; state: PullState | null } | null {
  const found = pulls.find(item => item.number === pull.number), snapshot = found?.snapshot;
  if (!found) return null;
  if (!snapshot) return { title: null, state: "unread" };
  if (pull.url && repository(pull.url) !== repository(snapshot.url)) return null;
  return { title: snapshot.title?.trim() || null, state: found.stale && snapshot.state !== "merged" ? "unread" : snapshot.state ?? null };
}

/**
 * When what was handed in was merged: the latest of its pull requests' times. Null where it names none, or one of them is not merged, has no
 * time on record, or was written as another repository's than the one the number read here is, or as an address that names no repository.
 */
export function mergedAtOf(delivery: Pick<Delivery, "artifactRef" | "parts">, /** The Task's own, for a hand-in that names none. */ own: number | null,
  pulls: readonly PullRequestStatus[]): string | null {
  const named = [delivery, ...delivery.parts ?? []].flatMap(held => {
    const number = pullRequestNumberOf(held.artifactRef);
    const url = addressIn(held.artifactRef);
    return number === null ? [] : [{ number, url, known: !!url || /^#\d+$/.test(held.artifactRef.trim()) }];
  });
  const times = (named.length || own === null ? named : [{ number: own, url: null, known: true }]).map(({ number, url, known }) => {
    const snapshot = pulls.find(item => item.number === number)?.snapshot;
    if (!known || snapshot?.state !== "merged" || !snapshot.mergedAt || url && repository(url) !== repository(snapshot.url)) return null;
    // Written one way, so that it compares with the times of the records.
    return new Date(snapshot.mergedAt).toISOString();
  });
  return times.length && times.every(time => time !== null) ? times.sort().at(-1)! : null;
}

export interface Piece {
  key: string;
  /** None: no kind fits it. */
  kind: PartKind | null;
  /** Its kind in words; of a pull request whose title was not read, with its number. */
  label: string;
  /** What the Task called it, or a pull request's number and title. None: the label says it all. */
  name: string | null;
  held: Held;
  pull: { number: number; url: string | null; state: PullState | null } | null;
}

/** As a heading of its own, where there is no column for the kind. */
export const headingOf = (piece: Piece): string =>
  piece.kind === "pull_request" ? piece.name ?? piece.label : piece.name ? `${piece.label}「${piece.name}」` : piece.label;

const fits = (kind: PartKind, held: Held): boolean => {
  const number = pullRequestNumberOf(held.artifactRef), ref = referenceOf(held)?.kind;
  return kind === "pull_request" ? number !== null : kind === "link" ? ref === "web" && number === null : ref === "document";
};
const kindOf = (held: Held): PartKind | null => {
  const ref = referenceOf(held)?.kind;
  return pullRequestNumberOf(held.artifactRef) !== null ? "pull_request" : ref === "document" ? "document" : ref === "web" ? "link" : null;
};

export function piecesOf(delivery: Pick<Delivery, "artifactRef" | "artifactRevision" | "projectId" | "parts">, wanted: readonly TaskPart[] | undefined,
  pulls: PullRequestsView["items"], /** The main piece's pull request, when it is one. */ main: { number: number; url: string | null } | null): Piece[] | null {
  const others = delivery.parts;
  if (!others?.length) return null;
  const claimed = (wanted ?? []).find(part => !part.without && !others.some(given => given.name === part.name) && fits(part.kind, delivery));

  const piece = (key: string, kind: PartKind | null, called: string | null, held: Held, address: { number: number; url: string | null } | null): Piece => {
    const label = kind ? partWords[kind].title : "交来的东西";
    if (kind === "pull_request" && address) {
      const read = readOf(pulls, address), title = read?.title;
      return { key, kind, label: title ? label : `${label} ${address.number}`, name: title ? `#${address.number} ${title}` : null, held,
        pull: { ...address, state: read?.state ?? null } };
    }
    // An address made of identifiers says nothing to a person.
    const name = called ?? (kind || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(held.artifactRef) ? null : held.artifactRef);
    return { key, kind, label, name: name === label ? null : name, held, pull: null };
  };

  const mainKind = claimed?.kind ?? kindOf(delivery);
  return [
    piece("main", mainKind, claimed?.name ?? null, delivery, main),
    // A pull request is only ever the main piece: the service takes none beside it.
    ...others.map((part, index) => piece(`part ${index}`, part.kind, part.name,
      { artifactRef: part.artifactRef, artifactRevision: part.artifactRevision, projectId: delivery.projectId }, null)),
  ];
}

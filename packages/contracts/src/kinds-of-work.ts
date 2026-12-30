/**
 * What a project does again and again (常做的活): `GET /api/projects/:projectId/kinds-of-work`. A kind of work is one page of the handbook, and a Task is of it
 * by naming that page as its method. Counted by the service from what is on record, asked of nobody.
 */
export interface KindsOfWork {
  asOf: string;
  /** Those that were done, the one done last first, and then those nobody did yet. */
  items: KindOfWork[];
  /** Tasks that handed something in and name no kind, or say it was not done before. */
  unsorted: number;
  /** The pages of the code cannot be read now: a kind may be missing or have its short name for a title, and `pageChangedAt` is null. */
  pagesUnread?: true;
}
export interface KindOfWork {
  /** The name of its page, as a Task names its method. */
  name: string;
  /** The name people read; the short one when its page is gone. */
  title: string;
  /** When what the page says was changed last; null: that cannot be told. */
  pageChangedAt: string | null;
  /** The squads that have `recent`, by the team file and by whoever has each Task now, in the order of that file. More than one: it is done by all of them. None: that cannot be told. */
  squads: Array<{ name: string; title: string | null }>;
  /** Who handed in the last one that was judged, and who judged it; null: none was. */
  people: { did: { actorId: string; sessionId: string | null }; checked: { actorId: string } | null } | null;
  /** Tasks of the kind that handed something in; not the cancelled ones. */
  done: number;
  /** The last eight of them, the oldest first. */
  recent: KindOfWorkDone[];
  /** The middle one of the times that `recent` took; null: none of them says. */
  usualMs: number | null;
  /** `exploring`: done fewer than five times. `steady`: the last six that were judged, of those whose Run was given the page as it is now, were all right at once. Else `trying`. Null: five or more, and its page is gone or cannot be read now, so there is nothing to go by. */
  standing: "exploring" | "trying" | "steady" | null;
}
export interface KindOfWorkDone {
  taskId: string; title: string;
  /** When something was handed in for the first time. */
  at: string;
  /** `right`: right at once. `back`: it was sent back, or handed in as failed, at least once. `unjudged`: nobody has said yet of the one handed in last. */
  result: "right" | "back" | "unjudged";
  /** From when it was begun until it was found right, the last time that was said; null: it was not, or nobody knows when it was begun. */
  tookMs: number | null;
}

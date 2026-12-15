// A task's title as people read it. Some titles were written with a leading 8-character id fragment ("8c87d4cd 发布复核…"); on the
// pages that fragment is noise, so it is left out of what is shown. The title itself is unchanged (search, links and commands keep it).
const idFragment = /^\s*[0-9a-f]{8}(?:[\s:：·\-—]+)(?=\S)/iu;

export function shownTaskTitle(title: string): string;
export function shownTaskTitle(title: string | null | undefined): string | null;
export function shownTaskTitle(title: string | null | undefined): string | null {
  if (title === null || title === undefined) return null;
  return title.replace(idFragment, "");
}

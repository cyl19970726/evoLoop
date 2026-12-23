/** On a page that is a stand-in: says that it is one, and what works already. It goes away with the stand-in. */
export function Unfinished({ children }: { children: string }) {
  return (
    <p role="note" className="mx-5 my-3 flex flex-none items-center gap-2.5 rounded-lg border border-dashed border-line-strong bg-raised px-4 py-3">
      <span aria-hidden="true" className="flex-none rounded-md border border-border px-1.5 text-label">还没做完</span>{children}
    </p>
  );
}

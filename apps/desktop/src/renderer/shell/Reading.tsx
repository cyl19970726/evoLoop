/** Still being read: a turning mark in place of words. Who does not see it is told by its name. */
import { LoaderCircle } from "lucide-react";

export const Reading = ({ what = "正在读", className = "" }: { what?: string; className?: string }) => (
  <span role="status" aria-label={what} title={what} className={`flex flex-none text-muted-foreground ${className}`}>
    <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
    <span className="sr-only">{what}</span>
  </span>
);

/** Beside a button that turns a mark of its own: what is inside a button is not heard apart from its name. */
export const Spoken = ({ what }: { what: string }) => <span role="status" aria-label={what} className="sr-only">{what}</span>;

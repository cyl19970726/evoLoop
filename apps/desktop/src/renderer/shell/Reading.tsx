/** Still being read: a turning mark in place of words. Who does not see it is told by its name. */
import { LoaderCircle } from "lucide-react";

export const Reading = ({ what = "正在读", className = "" }: { what?: string; className?: string }) => (
  <span role="status" aria-label={what} title={what} className={`flex flex-none text-muted-foreground ${className}`}>
    <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
  </span>
);

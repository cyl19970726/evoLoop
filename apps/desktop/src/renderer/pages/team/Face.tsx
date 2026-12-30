/** An agent's mark: the first letter of its name, without a colour: a name is not a state. */
import type { Who } from "../../../shared/who";

const sizes = { small: "size-6 rounded-md text-caption", row: "size-6 rounded-md text-caption", head: "size-8 rounded-lg text-body" } as const;

export function Face({ name, size = "row" }: { name: string; size?: keyof typeof sizes }) {
  return <span aria-hidden="true" className={`flex flex-none items-center justify-center border border-line-strong bg-selected font-semibold text-text-secondary ${sizes[size]}`}>{[...name][0]}</span>;
}

export type { Who };
export const Named = ({ who: { name, which } }: { who: Who }) => <span className="flex min-w-0 items-center gap-2">{name && <Face name={name} size="small" />}<span className="truncate" title={which ?? name ?? undefined}>{name ?? "没认出是谁"}</span></span>;

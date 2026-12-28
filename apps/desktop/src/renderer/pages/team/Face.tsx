/** An agent's mark: the first letter of its name, always in the same colour for one agent, whoever else is in the list. */
const colours = ["blue", "teal", "violet", "green", "amber"] as const;
const sizes = { small: "size-[22px] rounded-md text-[11px]", row: "size-[26px] rounded-[7px] text-caption", head: "size-10 rounded-lg text-[17px]" } as const;

export const colourOf = (id: string): string => `var(--role-${colours[[...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 0) % colours.length]})`;
export function Face({ id, name, size = "row" }: { id: string; name: string; size?: keyof typeof sizes }) {
  return <span aria-hidden="true" style={{ color: colourOf(id) }} className={`flex flex-none items-center justify-center border border-line-strong bg-selected font-semibold ${sizes[size]}`}>{[...name][0]}</span>;
}

export interface Who { id: string; /** Null: not known who. */ name: string | null; /** `它` is for an agent: what a person is called by is not known. */ it: string; /** Which one of those that go by that name. */ which?: string }
export const Named = ({ who: { id, name, which } }: { who: Who }) => <span className="flex min-w-0 items-center gap-2">{name && <Face id={id} name={name} size="small" />}<span className="truncate" title={which ?? name ?? undefined}>{name ?? "没认出是谁"}</span></span>;

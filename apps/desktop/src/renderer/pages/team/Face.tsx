/** An agent's mark: the first letter of its name, always in the same colour for one agent, whoever else is in the list. */
const colours = ["blue", "teal", "violet", "green", "amber"] as const;
const sizes = { small: "size-[22px] rounded-md text-[11px]", row: "size-[26px] rounded-[7px] text-caption", head: "size-10 rounded-lg text-[17px]" } as const;

export function Face({ id, name, size = "row" }: { id: string; name: string; size?: keyof typeof sizes }) {
  const colour = colours[[...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 0) % colours.length]!;
  return <span aria-hidden="true" style={{ color: `var(--role-${colour})` }} className={`flex flex-none items-center justify-center border border-line-strong bg-selected font-semibold ${sizes[size]}`}>{[...name][0]}</span>;
}

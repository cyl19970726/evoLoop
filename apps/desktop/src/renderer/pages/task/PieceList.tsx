/** 这次交了 N 样: one row a piece. A document or a drawing is read in 交来的; a pull request or a link opens outside. */
import { useState } from "react";
import { ChevronRight, ExternalLink, FileText, Frame, GitBranch, Link2 } from "lucide-react";
import { ask } from "../../data/hooks";
import { CopiedIcon, useCopied } from "../agent/Bar";
import type { Piece } from "./pieces";

const icons = { pull_request: GitBranch, prototype: Frame, document: FileText, link: Link2 } as const;
export const states = { open: ["开着", "text-running"], merged: ["已合并", "text-(--role-green)"], closed: ["已关闭", "text-text-secondary"], unread: ["没读到", "text-text-secondary"] } as const;

export const button = "flex h-8 flex-none items-center gap-1.5 rounded-md border border-line-strong px-2.5 font-semibold hover:bg-selected";
export const shutWords = "这里只打开 https 的地址，复制到浏览器里开";

export function CopyButton({ text }: { text: string }) {
  const [copied, copy] = useCopied();
  return <button type="button" className={button} onClick={() => copy(null, text)}>
    <CopiedIcon done={copied} size={14} />{copied === null ? "复制地址" : copied ? "已复制" : "没复制成"}</button>;
}

export function PieceIcon({ kind }: { kind: Piece["kind"] }) {
  const Icon = kind ? icons[kind] : FileText;
  return <Icon size={14} aria-hidden="true" className="flex-none text-muted-foreground" />;
}

/** Where a row goes outside; none: it is read in 交来的. */
const outside = (piece: Piece): string | null => piece.kind === "pull_request" ? piece.pull?.url ?? null : piece.kind === "link" ? piece.held.artifactRef : null;

function Row({ piece, stacked, onShow }: { piece: Piece; stacked: boolean; onShow: (key: string) => void }) {
  const [shut, setShut] = useState(false);
  const url = outside(piece), To = url ? ExternalLink : ChevronRight;
  const state = stacked && piece.pull?.state ? states[piece.pull.state] : null;
  const to = <To size={14} aria-hidden="true" className="flex-none text-muted-foreground" />;
  return (
    <li className="flex flex-col gap-1.5">
      <button type="button" onClick={() => url ? void ask("external.open", { url }).then(reply => setShut(!reply.ok)) : onShow(piece.key)}
        className={`flex w-full rounded-md border border-border px-3 py-2 text-left hover:bg-selected ${stacked ? "flex-col gap-1" : "items-center gap-2 bg-card"}`}>
        <span className={`flex items-center gap-2 ${stacked ? "" : piece.name ? "min-w-16 flex-none" : "min-w-0 flex-1"}`}>
          <PieceIcon kind={piece.kind} /><b className="font-semibold">{piece.label}</b>
          {stacked && <span className="ml-auto flex items-center gap-2">{state && <span className={`text-label ${state[1]}`}>{state[0]}</span>}{to}</span>}
        </span>
        {piece.name && <span className={`min-w-0 [overflow-wrap:anywhere] ${stacked ? "" : "flex-1"}`}>{piece.name}</span>}
        {!stacked && to}
      </button>
      {shut && url && <span className="flex flex-wrap items-center gap-2"><span role="alert" className="text-warning">{shutWords}</span><CopyButton text={url} /></span>}
    </li>
  );
}

export function PieceList({ pieces, stacked = false, onShow }: { pieces: readonly Piece[]; stacked?: boolean; onShow: (key: string) => void }) {
  return <ul className="flex flex-col gap-1.5">{pieces.map(piece => <Row key={`${piece.key} ${piece.held.artifactRef}`} piece={piece} stacked={stacked} onShow={onShow} />)}</ul>;
}

/** The list as it stands in the left column, above what the person is asked. */
export function PiecesHanded({ pieces, onShow }: { pieces: readonly Piece[]; onShow: (key: string) => void }) {
  const title = `这次交了 ${pieces.length} 样`;
  return <section aria-label={title} className="flex flex-col gap-2"><h3 className="font-semibold">{title}</h3><PieceList pieces={pieces} onShow={onShow} /></section>;
}

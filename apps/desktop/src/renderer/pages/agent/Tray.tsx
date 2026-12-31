/** What hangs on a box, drawn above its words (data/tray.ts): pictures small, files by name and size, each with a way to take it off. */
import { useEffect, useState } from "react";
import { FileText, X } from "lucide-react";
import { mediaFrom } from "../../../shared/attach";
import type { Tile } from "../../data/tray";
import { Why } from "../../shell/Why";
import { useMediaUrl } from "./bytes";

const size = (bytes: number): string => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
/** How long what never went on stands there. */
const passes = 5000;

export function Tray({ tiles, remove }: { tiles: readonly Tile[]; remove: (id: string) => void }) {
  // Only the one going up now turns: the ones behind it wait their turn.
  const next = tiles.find(tile => !tile.sent && !tile.bad)?.id;
  if (!tiles.length) return null;
  return (
    <ul aria-label="带着的图和文件" className="flex flex-wrap items-center gap-2">
      {tiles.map(tile => <Item key={tile.id} tile={tile} turning={tile.id === next} remove={remove} />)}
    </ul>
  );
}

function Item({ tile, turning, remove }: { tile: Tile; turning: boolean; remove: (id: string) => void }) {
  const [over, setOver] = useState(false);
  const passing = !!tile.bad?.passing, { id } = tile;
  // It stays while the pointer is on it.
  useEffect(() => {
    if (!passing || over) return;
    const timer = setTimeout(() => remove(id), passes);
    return () => clearTimeout(timer);
  }, [passing, over, id, remove]);
  const waiting = !tile.sent && !tile.bad;
  const ring = <span aria-hidden="true" className="step-spin size-4 flex-none rounded-full border-2 border-text-secondary border-t-running" />;
  const frame = `relative size-14 flex-none overflow-hidden rounded-md border ${tile.bad ? "border-destructive" : "border-line-strong"} bg-field`;
  if (tile.bad) return (
    // Without a reason from the service, the name says which one it was.
    <li title={tile.bad.why ? undefined : tile.name} onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} className="flex items-center gap-2">
      <span className={frame}>
        <Picture tile={tile} faded />
        {/* What the service said of it: under the pointer, on the keyboard, and read with the button. */}
        <Why words={tile.bad.why}>
          <button type="button" aria-label={`移除 ${tile.name}`} onClick={() => remove(id)}
            className="absolute inset-0 m-auto flex size-6 items-center justify-center rounded-full bg-destructive text-background"><X size={16} aria-hidden="true" /></button>
        </Why>
      </span>
      {/* Two that cannot go look alike: each says which file it is. */}
      <span role="status" className="flex h-8 items-center gap-2 rounded-md border border-line-strong px-2.5 text-label"><span className="max-w-[160px] truncate font-semibold">{tile.name}</span>{tile.bad.said}</span>
    </li>
  );
  if (tile.kind === "image") return (
    <li title={tile.name} className={frame} {...waiting ? { "aria-busy": true } : {}}>
      <Picture tile={tile} faded={waiting} />
      {turning && <span role="status" aria-label={`正在传 ${tile.name}`} className="absolute inset-0 m-auto flex size-4">{ring}</span>}
      <button type="button" aria-label={`移除 ${tile.name}`} onClick={() => remove(id)}
        className="absolute right-0.5 top-0.5 flex size-[18px] items-center justify-center rounded-full bg-black/80 text-white hover:bg-black"><X size={11} aria-hidden="true" /></button>
    </li>
  );
  return (
    <li className="flex h-12 max-w-full items-center gap-2 rounded-md border border-line-strong pl-3 pr-1 text-label" {...waiting ? { "aria-busy": true } : {}}>
      {turning ? <span role="status" aria-label={`正在传 ${tile.name}`} className="flex">{ring}</span> : <FileText size={16} aria-hidden="true" className="flex-none text-text-secondary" />}
      <span className={`min-w-0 max-w-[220px] truncate ${waiting ? "text-text-secondary" : ""}`}>{tile.name}</span>
      {tile.byteSize !== null && <span className="flex-none text-muted-foreground">{size(tile.byteSize)}</span>}
      <button type="button" aria-label={`移除 ${tile.name}`} onClick={() => remove(id)} className="flex size-6 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected"><X size={16} aria-hidden="true" /></button>
    </li>
  );
}

/** From its bytes while they are here; after a restart from the service, which has it. Where neither gives it, its name stands in its place. */
function Picture({ tile, faded }: { tile: Tile; faded: boolean }) {
  if (tile.kind !== "image") return null;
  // The whole of it, however it is shaped: a slice from the middle does not say which picture it is.
  const look = `size-full object-contain ${faded ? "opacity-40" : ""}`;
  if (tile.url) return <Drawn key={tile.url} url={tile.url} name={tile.name} className={look} />;
  return tile.sent ? <FromService sessionId={tile.sent.sessionId} mediaId={tile.sent.mediaId} name={tile.name} className={look} /> : <Named name={tile.name} />;
}
function FromService({ sessionId, mediaId, name, className }: { sessionId: string; mediaId: string; name: string; className: string }) {
  const picture = useMediaUrl(mediaFrom(sessionId), mediaId, "thumb");
  // Nothing while it is being read: the name is for one that will not be drawn.
  return picture.url ? <Drawn key={picture.url} url={picture.url} name={name} className={className} /> : picture.failed ? <Named name={name} /> : null;
}
function Drawn({ url, name, className }: { url: string; name: string; className: string }) {
  const [broken, setBroken] = useState(false);
  return broken ? <Named name={name} /> : <img src={url} alt={name} className={className} onError={() => setBroken(true)} />;
}
function Named({ name }: { name: string }) {
  // In the lower part of the square: the button that takes it off is in the upper corner.
  return <span className="flex size-full items-end px-0.5 pb-1"><span className="line-clamp-2 w-full text-center text-caption leading-4 text-text-secondary [overflow-wrap:anywhere]">{name}</span></span>;
}

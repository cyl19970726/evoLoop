/** What a menu of models holds (canvas board 103): them under the engine each runs on, and how hard to think under that. */
import { Check } from "lucide-react";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSegment, DropdownMenuSegmented, DropdownMenuSeparator } from "@evoloop/ui";
import type { OwnSessionModel } from "@evoloop/contracts/own-sessions";
import { Bars, EngineMark } from "./Answering";
import { effortSaid, engineNames, type Engine } from "./who";

/** What the service says of how hard a model can think. An older one says nothing. */
type Depths = { efforts?: readonly string[]; defaultEffort?: string };

/** The steps this model takes, and the one in use: the one picked where the model takes it, otherwise its own; null where neither is known. */
export function depthOf(model: OwnSessionModel | null, picked: string | null): { efforts: readonly string[]; effort: string | null } {
  const { efforts = [], defaultEffort } = (model ?? {}) as Depths;
  return { efforts, effort: [picked, defaultEffort].find(effort => !!effort && efforts.includes(effort)) ?? null };
}

/** The models under whose engine they run: what is picked is who does the work. */
export function Models({ models, chosen, onSelect }: { models: readonly OwnSessionModel[]; chosen: string; onSelect: (model: string) => void }) {
  const groups = (Object.keys(engineNames) as Engine[]).map(engine => ({ engine, models: models.filter(item => item.runtime === engine) })).filter(group => group.models.length);
  return groups.map((group, index) => (
    <DropdownMenuGroup key={group.engine} aria-label={engineNames[group.engine]}>
      {index > 0 && <DropdownMenuSeparator />}
      <DropdownMenuLabel className="flex items-center py-1"><EngineMark engine={group.engine} /></DropdownMenuLabel>
      {group.models.map(item => <Choice key={item.model} name={item.name} chosen={item.model === chosen} onSelect={() => onSelect(item.model)} />)}
    </DropdownMenuGroup>
  ));
}

export function Choice({ name, chosen, onSelect, side }: { name: string; chosen: boolean; onSelect: () => void; side?: string }) {
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <span className="flex w-4 flex-none justify-center">{chosen && <Check size={13} aria-label="已选" />}</span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {side && <span className="flex-none text-caption text-muted-foreground">{side}</span>}
    </DropdownMenuItem>
  );
}

/** How hard to think: only the steps the model takes, as the service lists them. None listed: nothing to pick, and nothing drawn. */
export function Depth({ efforts, chosen, onSelect }: { efforts: readonly string[]; chosen: string | null; onSelect: (effort: string) => void }) {
  if (!efforts.length) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>想多深</DropdownMenuLabel>
      <DropdownMenuSegmented aria-label="想多深" value={chosen ?? ""} onValueChange={onSelect}>
        {efforts.map(effort => {
          const said = effortSaid(effort);
          return (
            <DropdownMenuSegment key={effort} value={effort} className="h-auto flex-1 flex-col gap-1 py-1.5">
              {said.bars !== null && <Bars lit={said.bars} />}
              <span>{said.word}</span>
            </DropdownMenuSegment>
          );
        })}
      </DropdownMenuSegmented>
    </>
  );
}

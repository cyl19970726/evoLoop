import type { Reader, Transaction } from "@evoloop/contracts/ports";
import type { PostgresUnitOfWork } from "@evoloop/adapter-postgres";

/** Historical migration fixtures predate 057; omit ports whose tables are created after these fixtures, only until upgrade. */
export function withoutTaskTimingBeforeMigration(uow: PostgresUnitOfWork, isLegacy: () => boolean): void {
  withoutTeamReadsBeforeMigration(uow, isLegacy);
  const transaction = uow.transaction.bind(uow);
  uow.transaction = <T>(projectId: string, action: (tx: Transaction) => Promise<T>) =>
    transaction(projectId, tx => {
      // The stage milestone and ownership side tables (118) do not exist in these historical schemas either.
      if (isLegacy()) Object.defineProperties(tx, { team: { value: undefined }, taskTiming: { value: undefined }, putStageMilestone: { value: undefined }, putTaskStage: { value: undefined }, clearTaskStage: { value: undefined }, getTaskStage: { value: undefined } });
      return action(tx);
    });
}

/** Only the test seeding historical rows has no team or assignment tables. Current schemas must always enforce the policy. */
export function withoutTeamReadsBeforeMigration(uow: PostgresUnitOfWork, isLegacy: () => boolean): void {
  const read = uow.read.bind(uow);
  uow.read = <T>(projectId: string, action: (reader: Reader) => Promise<T>) =>
    read(projectId, reader => {
      if (isLegacy()) Object.defineProperties(reader, { team: { value: undefined }, sessionAssignments: { value: undefined } });
      return action(reader);
    });
}

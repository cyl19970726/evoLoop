// Public entry of the groups feature (群名册 and the groups on 团队 and on a group's agent page). Code outside features/groups/ imports only from
// this file; the app opens GroupRosterPage on demand from its own module.
export { TeamGroupBlock, TeamGroupFlags, groupDutyLine, useTeamGroups, type TeamGroups } from "./TeamGroups";
export { GroupSessionBanner, GroupSessionRail } from "./GroupSession";
export type { GroupReading } from "./groupModel";

import { homedir } from "node:os";
import { readFixedSkill, readRoleSkillSource, roleSkillReferences, roleSkillSourceReferences } from "../session-preparation/skills.js";
import { roleDescriptionDeliveries } from "../session-preparation/role-notices.js";
import { roleRuntimeView } from "../session-preparation/role-runtime-view.js";
import { teamSkills } from "../session-preparation/team-skills.js";
import { roleStanding } from "../session-preparation/role-standing.js";
import { supportsFixedHandoff } from "../runtime/material-cli-capability.js";
import { loadIntegrations, prepareMaterialCli } from "../configuration.js";
import type { ServerOptions, Shared } from "./shared.js";

/** What the web server is given about Roles: how one stands, what it runs with, whether a Session could be prepared for it, and its skills; and the skills of the whole team. */
export const roleRoutes = ({ pool, service, runner, runtimeConfig, currentProjectWriter, refreshTeams, skillSourceRoot, methodSource, roleBusinessSkillPaths }:
  Pick<Shared, "pool" | "service" | "runner" | "runtimeConfig" | "currentProjectWriter" | "refreshTeams" | "skillSourceRoot" | "methodSource" | "roleBusinessSkillPaths">) => ({
  roleStanding: (principal, projectId, roleId, days) => roleStanding({ pool, service }, principal, projectId, roleId, days),
  roleRuntimeView: (principal, projectId, roleId) => roleRuntimeView({ service, deliveries: (project, role) => roleDescriptionDeliveries(pool, project, role), runtime: runner ?? undefined,
    roleGrants: (project, role) => runtimeConfig?.enabled ? runtimeConfig.grants.filter(g => g.projectId === project && g.roleId === role)
      .map(g => ({ actorId: g.actorId, cwd: g.cwd })) : [],
    skillRoots: async (project, role) => ({ businessRoot: skillSourceRoot, businessPaths: await roleBusinessSkillPaths(project, role) }),
    claudeContextMode: runtimeConfig?.claude?.contextMode ?? null }, principal, projectId, roleId),
  teamSkills: (principal, projectId) => teamSkills({ service, fresh: refreshTeams, home: homedir(), skillRoots: async (project, role) => ({ businessRoot: skillSourceRoot, businessPaths: await roleBusinessSkillPaths(project, role) }) }, principal, projectId),
  sessionPreparation: async input => {
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const cli=current.runtime?.enabled ? await prepareMaterialCli(current.runtime.materialCli,input,
      {ready:value=>supportsFixedHandoff(value.command,value.cliActorId,input.projectId),projectWriter:currentProjectWriter}) : null;
    // The Role's entry as configured, whether or not it can be used: `session prepare` says which of the three reasons applies.
    const configuredRoleActor=current.residentQueue?.roleActors.find(value=>
      value.projectId===input.projectId&&value.roleId===input.roleId)??null;
    const roleActor=current.residentQueue?.enabled ? configuredRoleActor : null;
    const roleActorWriter=!!roleActor&&await currentProjectWriter(input.projectId,roleActor.actorId);
    const configured=current.runtime?.roleSkills.find(value=>value.projectId===input.projectId&&value.roleId===input.roleId);
    const paths=configured?.paths??[".agents/skills/evoloop-workflow/SKILL.md"];
    const skills=await roleSkillReferences(skillSourceRoot,paths).catch(()=>[]);
    return {runtimeAvailable:!!runner?.status().available,
      grantReady:!!current.runtime?.enabled&&current.hasRuntimeGrant({projectId:input.projectId,actorId:input.sessionActorId,
        roleId:input.roleId,authorizationScope:input.authorizationScope,cwd:input.cwd,sandbox:"danger-full-access",
        model:input.model,approvalPolicy:"never"}),
      cwdReady:await current.allowedRuntimeCwd(input.projectId,input.cwd),
      materialCli:cli,
      roleActorId:roleActor&&roleActorWriter?roleActor.actorId:null,
      roleActorState:(!current.residentQueue?.enabled?"queue_disabled":!roleActor?"no_entry":roleActorWriter?"ready":"actor_not_project_writer") as
        "ready"|"queue_disabled"|"no_entry"|"actor_not_project_writer",
      roleActorConfiguredId:configuredRoleActor?.actorId??null,
      skills:skills.map(value=>({...value,readSubcommand:`get '/api/projects/${input.projectId}/roles/${input.roleId}/skills/${value.path.split("/")[2]}?commit=${value.commit}&hash=${value.contentHash}'`}))};
  },
  taskMethods: projectId => methodSource.list(projectId),
  workRules: projectId => methodSource.rules(projectId),
  readRoleSkill: async (projectId,roleId,name,commit,hash) => {
    // A Role may change its current skill list; an earlier fixed handoff remains readable.
    const path=`.agents/skills/${name}/SKILL.md`;
    const skill=await readFixedSkill(skillSourceRoot,path,commit,hash);
    const references=await roleSkillSourceReferences(skillSourceRoot,path,commit);
    return {...skill,references:references.map(value=>({...value,
      readSubcommand:`get '/api/projects/${projectId}/roles/${roleId}/skills/${name}/source?path=${encodeURIComponent(value.path)}&via=${encodeURIComponent(path)}&commit=${commit}&hash=${value.contentHash}'`}))};
  },
  readRoleSkillSource: async (projectId,roleId,name,path,via,commit,hash) => {
    const skillPath=`.agents/skills/${name}/SKILL.md`;
    const trail=via.split("|");
    const source=await readRoleSkillSource(skillSourceRoot,skillPath,path,commit,hash,trail);
    return {...source,references:source.references.map(value=>({...value,
      readSubcommand:`get '/api/projects/${projectId}/roles/${roleId}/skills/${name}/source?path=${encodeURIComponent(value.path)}&via=${encodeURIComponent([...trail,path].join("|"))}&commit=${commit}&hash=${value.contentHash}'`}))};
  },
}) satisfies Partial<ServerOptions>;

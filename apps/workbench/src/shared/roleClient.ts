import type { RoleHandoff, RoleRecord, RoleRevision, RoleSessionBinding, RoleTrialReview } from "@evoloop/contracts/roles";
import type { Page } from "@evoloop/contracts";
import type { RoleRuntimeView, RoleStanding } from "@evoloop/contracts/role-skills";
import type { RoleSettingsRevision } from "@evoloop/contracts/role-settings";
import { request } from "./api";

const project = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const key = (id: string) => encodeURIComponent(id);
export function roleClient(token: string, projectId: string) {
  const base = `${project(projectId)}/roles`;
  return {
    list: (cursor?: string) => request<Page<RoleRecord>>(token, `${base}?limit=50${cursor ? `&cursor=${key(cursor)}` : ""}`, 15000),
    revisions: (id: string) => request<RoleRevision[]>(token, `${base}/${key(id)}/revisions`, 15000),
    reviews: (id: string) => request<RoleTrialReview[]>(token, `${base}/${key(id)}/reviews`, 15000),
    handoffs: (id: string) => request<RoleHandoff[]>(token, `${base}/${key(id)}/handoffs`, 15000),
    bindings: (id: string) => request<RoleSessionBinding[]>(token, `${base}/${key(id)}/bindings`, 15000),
    /** What role.yml set about how each Role runs (skills, engine actions, runtime); empty until a project directory is applied. */
    settings: () => request<{ items: RoleSettingsRevision[] }>(token, `${project(projectId)}/role-settings`, 15000),
    /** Live: the runtime is asked again on every read. */
    runtime: (id: string) => request<RoleRuntimeView>(token, `${base}/${key(id)}/runtime`, 20000),
    /** Live: the text in force, a pending revision, each Session's version and last work, and the work of the last `days` days. */
    standing: (id: string, days = 7) => request<RoleStanding>(token, `${base}/${key(id)}/standing?days=${days}`, 20000),
  };
}

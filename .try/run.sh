cat > tests/integration/zz-visible.test.ts <<'VISEOF'
// A throwaway check, never merged: the lines of a hand-over note run against this version's service and command line.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import pg from "pg";
import { seedFixtureRole } from "./role-fixture.test.js";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import { buildServer } from "../../apps/coordinator/src/server.ts";
import { SeatService, type SeatServiceDeps } from "../../apps/coordinator/src/seats/service.ts";
import { readProjectTimeZones } from "../../apps/coordinator/src/project-time-zone.ts";
import { teamOf } from "../../apps/desktop/src/main/team.ts";
import { watched, goalTitle } from "../../apps/desktop/src/shared/goal-map.ts";

const IDS = {"P": "af607b0b-8103-44a3-b6a7-8fd4dca1585d", "R": "095663bc-beb8-4c64-876b-fd0d2bcbd609", "S1": "db8bb90a-fb39-4a43-a6c4-678e84410c8b", "S2": "36e05505-c126-48ee-ba7f-1f4be23e3838", "S3": "a0c1241d-f556-481b-835c-e1c7364a11e6", "S4": "e753ba8d-e48f-4257-8cd7-62f36b019c4f"};
const PAGE2 = "P=af607b0b-8103-44a3-b6a7-8fd4dca1585d; R=095663bc-beb8-4c64-876b-fd0d2bcbd609\nW='每个群各进各的助手'\nE seat register --project $P --role $R --name group-a --session db8bb90a-fb39-4a43-a6c4-678e84410c8b --reason \"$W\" --seat ed5d6dcc-02b7-440d-b33c-f2d1b698d278 --operation 3f2370a6-4d9f-4ee3-a586-68d80589e51f\nE seat register --project $P --role $R --name group-b --session 36e05505-c126-48ee-ba7f-1f4be23e3838 --reason \"$W\" --seat 834d0ca1-3d88-4c99-8834-c352493dc7ae --operation de83cac6-a565-4701-8f59-eb0feaa72665\nE seat register --project $P --role $R --name group-c --session a0c1241d-f556-481b-835c-e1c7364a11e6 --reason \"$W\" --seat b97b12d5-0229-450f-a88c-61186704018f --operation a20a33a2-13f6-4a9f-bfd2-84eba0a95f23\nE seat register --project $P --role $R --name group-d --session e753ba8d-e48f-4257-8cd7-62f36b019c4f --reason \"$W\" --seat be38d369-6e0a-434d-b7f8-bf5be6b97aa3 --operation e47f1270-f77a-4075-9609-4cfe90d8a295\nE seat list --project $P\n";
const PAGE6 = "P=af607b0b-8103-44a3-b6a7-8fd4dca1585d\nnew() { uuidgen | tr 'A-Z' 'a-z'; }\nG=$(new); M=$(new)\n\ncat > goal.json <<EOF\n{ \"type\": \"goal.create\", \"projectId\": \"$P\", \"operationId\": \"$(new)\", \"goalId\": \"$G\",\n  \"outcome\": \"演练用的目标：编的，不是真的\",\n  \"constraints\": \"无\", \"consumer\": \"使用者\", \"authority\": \"使用者\", \"scope\": \"all\", \"owner\": \"leader\" }\nEOF\nE command run goal.json\n\ncat > measure.json <<EOF\n{ \"type\": \"goal.measure.set\", \"projectId\": \"$P\", \"operationId\": \"$(new)\", \"goalId\": \"$G\", \"measureId\": \"$M\",\n  \"what\": \"编的数\", \"unit\": \"单\", \"target\": 100, \"better\": \"higher\", \"dueOn\": \"2027-01-31\" }\nEOF\nE command run measure.json\n\ncat > reading.json <<EOF\n{ \"type\": \"goal.reading.record\", \"projectId\": \"$P\", \"operationId\": \"$(new)\", \"goalId\": \"$G\", \"readingId\": \"$(new)\", \"measureId\": \"$M\",\n  \"value\": 12, \"readOn\": \"2026-12-28\", \"source\": \"编的，演练用\" }\nEOF\nE command run reading.json\n\nE goal map --project $P\n";
const database = process.env.TEST_DATABASE_URL!;

test("the lines of the note, as written", async t => {
  const schema = `vis_${randomUUID().replaceAll("-", "")}`;
  await migrate(database, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const uow = new PostgresUnitOfWork(pool), now = () => new Date().toISOString();
  const service = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID }, hasher: { hash: (v: string) => createHash("sha256").update(v).digest("hex") },
    memberRegistered: async () => true, sessionLineBusinessActor: async (_project: string, sessionId: string) => signs.get(sessionId) ?? null } as never);
  signs.set(lead, "lead"); for (const id of [IDS.S1, IDS.S2, IDS.S3, IDS.S4, internal]) signs.set(id, "group-assistant");
  const projectId = IDS.P, groupRole = IDS.R, leadRole = randomUUID(), lead = randomUUID(), internal = randomUUID();
  const signs = new Map<string, string>();
  const token = randomUUID() + randomUUID();
  const credentials = [{ token, actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"] as const, decisions: true }];
  const seats = new SeatService({ uow, execute: (principal: never, command: never, guard: never) => service.execute(principal, command, [], undefined, guard, true, false),
    authority: async () => null, revision: async () => "1", grants: async () => ({ messagesEnabled: false, fromTeam: false, hubGrant: () => false, sessionMessages: { grants: [] } }),
    identities: async () => credentials, signer: async () => null, posted: () => {}, canWrite: () => true, now } as unknown as SeatServiceDeps);
  const zones = readProjectTimeZones([{ projectId, timeZone: "Asia/Shanghai" }]);
  assert.equal(zones.projectTimeZonesError, null);
  const app = await buildServer({ service, credentials: credentials as never, seats, goalMapPool: pool,
    projectTimeZone: async id => zones.projectTimeZones.find(zone => zone.projectId === id)?.timeZone ?? null });
  const apiUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => { await app.close(); await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end(); });

  const created = await service.execute({ ...credentials[0], identityKind: "human" } as never, { type: "project.create", projectId, operationId: randomUUID(), title: "Rehearsal" } as never);
  assert.equal((created as { status: string }).status, "applied", JSON.stringify(created));
  await seedFixtureRole(pool, projectId, leadRole, { title: "Lead", templateKey: "lead" });
  await seedFixtureRole(pool, projectId, groupRole, { title: "Group assistant" });
  const sessions: Array<[string, string]> = [[lead, leadRole], [IDS.S1, groupRole], [IDS.S2, groupRole], [IDS.S3, groupRole], [IDS.S4, groupRole], [internal, groupRole]];
  for (const [sessionId, roleId] of sessions) await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/rehearsal','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, sessionId, roleId, `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);

  const work = await mkdtemp(join(tmpdir(), "vis-"));
  await mkdir("out", { recursive: true });
  const cli = resolve("apps/cli/dist/main.js");
  async function run(name: string, lines: string) {
    const script = join(work, `${name}.sh`);
    await writeFile(script, `set -euo pipefail\nE() { "${process.execPath}" "${cli}" "$@"; echo; }\ncd "${work}"\n${lines}`);
    const result = await new Promise<{ code: number | null; out: string; err: string }>((done, fail) => {
      const child = spawn("bash", [script], { env: { ...process.env, EVOLOOP_API_URL: apiUrl, EVOLOOP_TOKEN: token, EVOLOOP_PROJECT: projectId, EVOLOOP_STATE_DIR: join(work, "state") } });
      let out = "", err = "";
      child.stdout.on("data", d => { out += String(d); }); child.stderr.on("data", d => { err += String(d); });
      child.once("error", fail); child.once("close", code => done({ code, out, err }));
    });
    await writeFile(`out/${name}.txt`, `exit ${result.code}\n--- stdout\n${result.out}\n--- stderr\n${result.err}`);
    assert.equal(result.code, 0, result.err.slice(-2000));
    return result.out;
  }
  const api = async <T>(path: string) => await (await fetch(`${apiUrl}/api/projects/${projectId}${path}`, { headers: { authorization: `Bearer ${token}` } })).json() as T;
  const observed = sessions.map(([sessionId, roleId], index) => ({ key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, runtimeState: "ready", roles: [{ id: roleId }], lastProgressAt: `2026-12-28T0${index}:00:00Z` }));
  const rows = async () => {
    const roles = (await api<{ items: never[] }>("/roles?limit=100")).items, listed = await api<never[]>("/seats");
    return teamOf(roles, observed as never, [], Array.isArray(listed) ? listed : []).members
      .map(member => `${member.name} -> ${member.sessionIds.map(id => id === internal ? "INTERNAL" : id === lead ? "lead" : `S${[IDS.S1, IDS.S2, IDS.S3, IDS.S4].indexOf(id) + 1}`).join(",")}`);
  };
  const before = await rows();
  await run("page2", PAGE2);
  await run("page2-again", PAGE2);
  const after = await rows();
  await run("plan-no-team", `E seat plan --project ${projectId}`);
  await writeFile(join(work, "team.yml"), `apiVersion: evoloop/v1\nkind: Team\nprojectId: ${projectId}\nexpectedVersion: 0\nreason: rehearsal\nspec:\n  members:\n    - { name: leader, actorId: lead, roleId: ${leadRole}, sessionId: ${lead} }\n` +
    [IDS.S1, IDS.S2, IDS.S3, IDS.S4].map((id, i) => `    - { name: group-${"abcd"[i]}, actorId: group-assistant, roleId: ${groupRole}, sessionId: ${id} }\n`).join("") + "  routes: []\n");
  const preview = JSON.parse(await run("team-plan", `E team plan team.yml`)) as { hash: string };
  await run("team-apply", `E team apply team.yml --project ${projectId} --hash ${preview.hash}`);
  await run("plan-after-team", `E seat plan --project ${projectId}`);
  const afterTeam = await rows();
  await run("page6", PAGE6);
  const map = await api<{ timeZone: string; today: string; measures: boolean; goals: Array<{ outcome: string; measure: unknown }> }>("/goal-map");
  const card = map.goals.map(goal => ({ title: goalTitle(goal as never), seen: watched(map as never, goal as never) }));
  await writeFile("out/seen.json", JSON.stringify({ before, after, afterTeam, timeZone: map.timeZone, today: map.today, card }, null, 2));
  console.log(JSON.stringify({ before, after, afterTeam, timeZone: map.timeZone, today: map.today, card }, null, 2));
  console.log((await run("plan-print", `E seat plan --project ${projectId}`)));
});
VISEOF
npm run build:packages
npm run test:db -- tests/integration/zz-visible.test.ts

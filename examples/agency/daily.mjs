// Input is a bounded, redacted daily snapshot, not chat history. No network or business writes.
import { readFile } from "node:fs/promises";
import { z } from "zod";

const item = z.strictObject({
  caseTaskId: z.uuid(), devTaskId: z.uuid().optional(),
  surface: z.enum(["agency", "admin", "api", "mail"]),
  step: z.enum(["status", "prefill", "submit", "receipt", "delivery"]),
  gap: z.enum(["missing", "unclear", "unavailable", "inconsistent", "duplicate"]),
  impact: z.enum(["blocked", "workaround", "friction"]),
  state: z.enum(["suspected", "confirmed", "fixing", "retest", "reopened", "verified"]),
}).refine(r => !["fixing", "retest", "reopened", "verified"].includes(r.state) || !!r.devTaskId);
const snapshot = z.strictObject({ day: z.iso.date(), items: z.array(item).max(10000) });
const destination = { suspected: "reproduce", confirmed: "dev", fixing: "dev", retest: "verify", reopened: "dev", verified: "reportBack" };

export function summarize(input) {
  const data = snapshot.safeParse(input);
  if (!data.success) throw new Error("Invalid redacted snapshot. Check the field list and Task references.");
  const groups = new Map(), seen = new Set();
  for (const r of data.data.items) {
    const key = [r.surface, r.step, r.gap].join("/");
    const ref = key + "/" + r.caseTaskId;
    if (seen.has(ref)) throw new Error("Supply one current state per case and issue.");
    seen.add(ref);
    const group = groups.get(key) ?? { key, urgent: false, devTasks: new Set(), next: {} };
    if (r.devTaskId) group.devTasks.add(r.devTaskId);
    if (r.impact === "blocked" && r.state !== "verified") group.urgent = true;
    (group.next[destination[r.state]] ??= []).push(r.caseTaskId);
    groups.set(key, group);
  }
  return { day: data.data.day, issues: [...groups.values()].map(g => ({
    key: g.key, urgent: g.urgent, devTasks: [...g.devTasks].sort(), reconcileDuplicates: g.devTasks.size > 1,
    next: Object.fromEntries(Object.entries(g.next).sort(([a], [b]) => a.localeCompare(b)).map(([k, ids]) => [k, ids.sort()])),
  })).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.key.localeCompare(b.key)) };
}

if (import.meta.main) {
  try {
    const raw = await readFile(process.argv[2], "utf8");
    console.log(JSON.stringify(summarize(JSON.parse(raw)), null, 2));
  } catch {
    console.error("Expected one valid redacted daily snapshot file. No report created.");
    process.exitCode = 2;
  }
}

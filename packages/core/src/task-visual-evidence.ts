import { taskVisualSide, taskVisualPrototype, type DocumentBasis, type TaskRevision } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";

/** Capture the published revision at registration. Later publication never changes this snapshot. */
export async function taskVisualEvidence(tx: Reader, affectsInterface: boolean | undefined, documentIds: string[],
  selected?: DocumentBasis[]): Promise<TaskRevision["visualEvidence"]> {
  if (affectsInterface === undefined) return undefined;
  const documents: DocumentBasis[] = [];
  if (affectsInterface) {
    const sides = new Set<string>();
    for (const id of documentIds) {
      const doc = await tx.getDocument(id);
      if (!doc || doc.status === "archived" || !doc.adoptedRevisionId) continue;
      const revisionId = selected ? selected.find(item => item.documentId === id)?.revisionId : doc.adoptedRevisionId;
      if (!revisionId || revisionId !== doc.adoptedRevisionId && !await tx.hasDocumentAdoption(id, revisionId)) continue;
      const revision = await tx.getDocumentRevision(id, revisionId);
      if (!revision) continue;
      const roles = revision.assetsManifest.map(taskVisualSide).filter(side => side !== null);
      if (taskVisualPrototype(revision)) roles.push("target");
      if (roles.length) documents.push({ documentId: id, revisionId });
      for (const side of roles) sides.add(side);
    }
    const missing = [!sides.has("current") && "当前截图（current/）", !sides.has("target") && "目标图或静态原型（target）"].filter(Boolean);
    if (missing.length) throw new DomainError("TASK_VISUAL_EVIDENCE_REQUIRED", "请关联已发布的固定材料，缺少" + missing.join("、"));
  }
  return { affectsInterface, documents: documents.sort((a, b) => a.documentId.localeCompare(b.documentId)) };
}


/** Only an explicit choice of a different revision for a visual document changes its pictures. */
export async function reselectVisualRevisions(tx: Reader, prior: TaskRevision, selected: DocumentBasis[]) {
  const fixed = prior.visualEvidence;
  if (!fixed?.affectsInterface) return {};
  const documents = fixed.documents.map(item => selected.find(ref => ref.documentId === item.documentId) ?? item);
  if (documents.every((item, i) => item.revisionId === fixed.documents[i]?.revisionId)) return {};
  const visualEvidence = await taskVisualEvidence(tx, true, documents.map(item => item.documentId), documents);
  return visualEvidence ? { visualEvidence } : {};
}

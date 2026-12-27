import { z } from "zod";

// Its own module, parsed through `manifestCommandSchema`, so the workbench's first load does not carry it.
const id = z.uuid();

/** Which day a report is the daily report of; null takes that away. It changes neither the text nor its revisions, so what was delivered stays as it was. */
export const reportDayCommandSchema = z.strictObject({ projectId: id, operationId: id, type: z.literal("document.reportDay.set"),
  documentId: id, expectedVersion: z.number().int().positive(), reportDay: z.iso.date().nullable(), reason: z.string().trim().min(1).max(4000) });

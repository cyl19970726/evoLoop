import { createHash } from "node:crypto";
import { z } from "zod";

const app = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const conversation = z.string().regex(/^[0-9a-f]{32}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const claimToken = z.string().regex(/^[0-9a-f]{48}$/);
const request = {
  conversation_id:conversation, delivery_id:z.number().int().positive().safe(),
  request_id:z.string(), creation_id:z.string().regex(/^[0-9a-f]{32}$/),
  turn_id:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/)
};
const exact = (value: {conversation_id:string;delivery_id:number;request_id:string}) =>
  value.request_id === `reply-${value.conversation_id}-${value.delivery_id}`;
export function observedMethods(text: z.ZodString) {
  return {
    create_reply_once:z.strictObject({...request,token:claimToken,text:text.refine(v=>Buffer.from(v).toString()===v)}).refine(exact),
    reply_result:z.strictObject(request).refine(exact),
    complete_observed_reply:z.strictObject({...request,token:claimToken,
      reason:z.string().refine(value => !!value.trim() && !value.includes("\0") &&
        Buffer.from(value).toString()===value && Buffer.byteLength(value, "utf8") <= 512)}).refine(exact)
  } as const;
}

export function observedPins(entries:Readonly<Record<string,string>>|undefined): ReadonlyMap<string,string> {
  return new Map(Object.entries(entries??{}).map(([cid, publisher])=>[conversation.parse(cid), app.parse(publisher)]));
}

const receipt = z.strictObject({application_id:app,conversation_id:conversation,request_id:z.string(),
  creation_id:request.creation_id,text_sha256:digest,status:z.string(),attempt_number:z.number().int().nonnegative().safe()});
const completed = z.strictObject({delivery_id:request.delivery_id,decision:z.literal("reply"),
  status:z.literal("replied"),request_id:z.string()});
type Row=Record<string,unknown>;

export function validObservedResult(method:string,params:Row,result:Row,publisher:string|undefined):boolean {
  if (!publisher || result.request_id !== `${publisher}.${params.request_id}`) return false;
  if (method==="complete_observed_reply") return completed.safeParse(result).success && result.delivery_id===params.delivery_id;
  if (!receipt.safeParse(result).success || result.application_id!==publisher ||
      result.conversation_id!==params.conversation_id || result.creation_id!==params.creation_id) return false;
  if (method==="create_reply_once" &&
      result.text_sha256!==createHash("sha256").update(String(params.text),"utf8").digest("hex")) return false;
  if (result.status==="managed_queued") return result.attempt_number===0;
  return method==="reply_result" && result.attempt_number===1 &&
    ["attempt_recorded","ui_observed","recipient_confirmed","failed","indeterminate"].includes(String(result.status));
}

// JSON.parse silently keeps the last duplicate field. Validate keys in every nested
// object before consuming a signed-in gateway response (including escaped spellings).
export function uniqueJson(raw:string):unknown {
  const value:unknown=JSON.parse(raw);
  const stack:Array<Set<string>>=[];
  for(const token of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)){
    const part=token[0];
    if(part==="{")stack.push(new Set());
    else if(part==="}")stack.pop();
    else if(part.endsWith(":")){
      const key=JSON.parse(part.slice(0,-1)) as string;
      const keys=stack.at(-1)!;
      if(keys.has(key))throw new Error("Duplicate response key");
      keys.add(key);
    }
  }
  return value;
}

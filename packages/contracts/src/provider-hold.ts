import { z } from 'zod';

const id=z.uuid(), text=z.string().trim().min(1).max(4000), version=z.number().int().positive();
export const providerSchema=z.enum(['codex','claude']);
/** Failure categories that mean the account, not the work, is the problem: every Session of the provider would fail the same way. */
export const providerHoldCategories=['quota_exhausted','authentication_failed'] as const;
export const holdsProvider=(category:string|null|undefined):boolean=>
  !!category&&(providerHoldCategories as readonly string[]).includes(category);

/**
 * Failure categories that say "not now", about one request and not about the account: a rate limit, or a service without room.
 * They never pause the provider. The message goes back to its queue and is tried again after a wait.
 */
export const retriesAfterWait=(category:string|null|undefined):boolean=>category==='rate_limited'||category==='provider_unavailable';
const MINUTE=60_000;
/** Waits before each new try of a message the provider had no room for: about six hours in all, then it fails like any other. */
export const RATE_LIMIT_RETRY_DELAYS_MS:readonly number[]=[0.5,1,2,5,10,15,30,30,60,60,60,60].map(minutes=>minutes*MINUTE);
/** A Session whose gate such a failure closed (a Task Run, or a message past its last try) is opened again after this wait. */
export const RATE_LIMITED_GATE_WAIT_MS=2*MINUTE;

/** Who a release or a resume made by the system itself is recorded under. No token can carry this name's authority. */
export const PROVIDER_RECOVERY_ACTOR='system:provider-recovery';
/**
 * Who a resume after a lost Codex child is recorded under (view child_loss_recoverable_gate, migration 214, names it too: it opens a
 * Session's gate this way at most once in 30 minutes). No token can carry this name's authority.
 */
export const CHILD_LOSS_RECOVERY_ACTOR='system:runtime-recovery';
/** A gate a lost child closed is opened this long after it closed, once the runtime is back. */
export const CHILD_LOSS_GATE_WAIT_MS=30_000;
/**
 * The on-call notice of such a loss (session-attention/pump.ts) waits at most this long for the system's own recovery: for the readback
 * of the original Turn, and then for the gate to open. Anything still in the way after that is told. What the system does not recover
 * from (a protocol violation, an outcome read back as unknown, a queue claim) is told without this wait, as before.
 */
export const CHILD_LOSS_ALERT_HOLD_MS=3*MINUTE;
/** Losses the system recovers from: the child or its pipes went away, or this side cut a line over its own size bound. Not `protocol_error`. */
export const RECOVERABLE_CHILD_LOSSES:readonly string[]=['process_exited','stdout_closed','stdin_error','line_limit'];
/** The system tries a spent quota by itself at most this often per hold; after that only a person releases it. */
export const PROVIDER_PROBE_MAX_ATTEMPTS=12;
/** After a try that did not pass: the wait before the next one, unless the provider named a later reset. */
const PROBE_DELAYS_MS:readonly number[]=[5,10,20,30,60,60,120,120,240,240,240].map(minutes=>minutes*MINUTE);
/** A hold whose failure named no reset time is first tried after this long. */
const PROBE_WITHOUT_RESET_MS=30*MINUTE;
/** The provider answers "reset at 04:20" in whole minutes, so the first try waits one more. */
const PROBE_RESET_MARGIN_MS=MINUTE;
/** A hold opened soon after the system released the last one: the small request passed but real work did not, so wait longer. */
export const PROBE_REOPENED_WITHIN_MS=60*MINUTE;
const PROBE_REOPENED_WAIT_MS=30*MINUTE;
/** This many such reopenings in a row and the small request no longer says anything about real work: only a person releases the next one. */
export const PROBE_MAX_QUICK_REOPENS=2;
/**
 * How many times in a row, up to a hold opened at `openedAt`, the provider was paused again soon after a release by the system.
 * `released`: the provider's earlier holds, latest first. A release by a person starts the count over.
 */
export function quickReopens(released:readonly{openedAt:string;releasedAt:string;releasedBy:string|null}[],openedAt:string):number{
  let count=0,next=Date.parse(openedAt);
  for(const hold of released){
    if(hold.releasedBy!==PROVIDER_RECOVERY_ACTOR||next-Date.parse(hold.releasedAt)>=PROBE_REOPENED_WITHIN_MS)break;
    count++;next=Date.parse(hold.openedAt);
  }
  return count;
}
/** When a new hold is first tried; null when only a person releases it: a rejected login, or a provider that keeps closing right after it passed a try. */
export function firstProbeAt(hold:{category:string;quotaResetAt:string|null;openedAt:string;quickReopens:number}):string|null{
  if(hold.category!=='quota_exhausted'||hold.quickReopens>=PROBE_MAX_QUICK_REOPENS)return null;
  const opened=Date.parse(hold.openedAt),reset=hold.quotaResetAt?Date.parse(hold.quotaResetAt):NaN;
  const due=Number.isFinite(reset)?Math.max(reset,opened)+PROBE_RESET_MARGIN_MS:opened+PROBE_WITHOUT_RESET_MS;
  return new Date(hold.quickReopens?Math.max(due,opened+PROBE_REOPENED_WAIT_MS):due).toISOString();
}
/** After the `attempt`-th try did not pass; null once the tries are used up. */
export function nextProbeAt(attempt:number,now:string,quotaResetAt:string|null):string|null{
  if(attempt>=PROVIDER_PROBE_MAX_ATTEMPTS)return null;
  const wait=PROBE_DELAYS_MS[Math.min(Math.max(attempt,1),PROBE_DELAYS_MS.length)-1]!;
  const reset=quotaResetAt?Date.parse(quotaResetAt)+PROBE_RESET_MARGIN_MS:0;
  return new Date(Math.max(Date.parse(now)+wait,Number.isFinite(reset)?reset:0)).toISOString();
}

export const providerHoldCommands=[
  /** One decision frees the provider and resumes every Session whose gate was closed by the hold's quota/auth failure. */
  z.strictObject({projectId:id,operationId:id,type:z.literal('runtime.providerHold.release'),
    provider:providerSchema,holdId:id,expectedVersion:version,evidenceRef:text,reason:text}),
];
export type ProviderHoldCommand=z.infer<typeof providerHoldCommands[number]>;

export interface ProviderHold {
  projectId:string;id:string;provider:'codex'|'claude';state:'held'|'released';category:string;
  quotaResetAt:string|null;quotaResetText:string|null;
  causeSessionId:string|null;causeMessageId:string|null;reason:string;version:number;openedAt:string;
  /** When the system next tries the provider by itself; null when it will not (authentication, tries used up, released). */
  nextProbeAt:string|null;probeAttempts:number;
  /** The latest of those tries, in the hold list only; `outcome` null: started and not reported back. */
  lastProbe:{at:string;outcome:'passed'|'refused'|'error'|null;detail:string|null}|null;
  releasedAt:string|null;releasedBy:string|null;releaseReason:string|null;
  /** Sessions resumed by the release and those it could not resume, with the refusal code. */
  releaseSummary:{resumed:string[];skipped:{sessionId:string;code:string}[]}|null;
}
export interface ProviderHoldImpact {
  sessionId:string;gatePhase:string|null;blockedByQuotaFailure:boolean;queuedMessages:number;
}
export interface ProviderHoldView extends ProviderHold {
  /** Live for a held provider; empty once released. */
  impact:ProviderHoldImpact[];
  queuedMessages:number;
}
export interface ProviderHoldListing { items:ProviderHoldView[]; observedAtUtc:string }
export const providerHeldMessage=(provider:string,category:string,nextProbeAt:string|null)=>
  `模型服务${provider}的${category==='authentication_failed'?'鉴权失败':'额度不足'}，已暂停该提供方的新 Turn；新消息照常保存排队。${category==='quota_exhausted'&&nextProbeAt?'到恢复时间系统会自动试调，通了就放行；也可以由账户使用者处理后，':'由账户使用者处理后，'}在“运行受阻”处一次放行。`;

#!/usr/bin/env node
// Synthetic one-shot gateway-client command. It never contacts wx-cli.
import {createHash} from "node:crypto";
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const params = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const method = process.argv[4];
const mode = /client-([a-z_]+)\.json$/.exec(process.argv[3] ?? "")?.[1];
if (mode === "timeout") setTimeout(() => {}, 60_000);
else if (mode === "error") process.exit(2);
else if (mode === "oversize") process.stdout.write("x".repeat(1024 * 1024 + 1));
else if (mode === "malformed") process.stdout.write("not json");
else if (mode === "env") process.stdout.write(JSON.stringify({ protocol_version: 1, id: "fixture-correlation", ok: true,
  result: { application_id: "fixture_app", conversation_id: params.conversation_id, request_id: `fixture_app.${params.request_id}`, leaked: process.env.EVOLOOP_TOKEN ?? null } }));
else if (["empty_claim", "busy_claim", "busy_with_token"].includes(mode) && method === "inbox_claim") {
  process.stdout.write(JSON.stringify({ protocol_version: 1, id: "fixture-correlation", ok: true,
    result: { status: mode === "empty_claim" ? "empty" : "session_busy",
      ...(mode === "busy_with_token" ? { token: "synthetic-lease" } : {}) } }));
} else if (["reject", "operation_failed", "response_too_large", "already_created", "creation_conflict", "not_found", "backend_unavailable"].includes(mode)) {
  process.stdout.write(JSON.stringify({ protocol_version: 1, id: "fixture-correlation", ok: false,
    error: { code: mode === "reject" ? "permission_denied" : mode } }));
  process.exitCode = 1;
} else if (mode === "unknown") {
  process.stdout.write(JSON.stringify({ protocol_version: 1, id: "fixture-correlation", ok: false, error: { code: "result_unknown" } }));
  process.exitCode = 1;
} else {
  const result = { application_id: "fixture_app", conversation_id: params.conversation_id, ...(params.delivery_id ? { delivery_id: params.delivery_id } : {}),
    ...(params.request_id ? { request_id: `fixture_app.${mode === "wrong_id" ? "other" : params.request_id}` } : {}), status: "pending" };
  if (["create_reply_once","reply_result","complete_observed_reply"].includes(method)) {
    const done=method==="complete_observed_reply";
    const request_id=`fixture_app.${params.request_id}`;
    Object.keys(result).forEach(key=>delete result[key]);
    if(done)Object.assign(result,{delivery_id:params.delivery_id,decision:"reply",status:"replied",request_id});
    else Object.assign(result,{application_id:"fixture_app",conversation_id:params.conversation_id,request_id,
      creation_id:params.creation_id,status:method==="create_reply_once"?"managed_queued":"ui_observed",
      attempt_number:method==="create_reply_once"?0:1,
      text_sha256:createHash("sha256").update(params.text??"original").digest("hex")});
    if(mode==="wrong_id")result.request_id="other."+params.request_id;
    if(mode==="wrong_attempt")result.attempt_number=2;
    if(mode==="wrong_creation")result.creation_id="f".repeat(32);
    if(mode==="wrong_digest")result.text_sha256="b".repeat(64);
    if(mode==="wrong_decision")result.decision="skip";
    if(mode==="unexpected")result.extra="unexpected";
    if(mode==="duplicate"){
      const wire=JSON.stringify({protocol_version:1,id:"synthetic",ok:true,result});
      process.stdout.write(wire.replace('"request_id":','"request_\\u0069d":"other","request_id":'));
      process.exit(0);
    }
  }
  if (method === "binding") {
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { conversation_id: params.conversation_id, owner: "fixture-owner", epoch: 1,
      control: "active", owner_session_ref: "fixture-session", thread_id: "fixture-thread" });
    if (mode === "missing_pin") result.owner_session_ref = null;
    if (mode === "wrong_thread") result.thread_id = "other-thread";
  }
  if (method === "inbox_status") {
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { conversation_id: params.conversation_id, owner: "fixture-owner", epoch: 1,
      deliveries: [{ delivery_id: 4, owner: "fixture-owner", epoch: 1, cursor_start: 2, cursor_end: 3,
        status: "pending", session_ref: "fixture-session" }] });
  }
  if (method === "inbox_show") {
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { conversation_id: params.conversation_id, delivery_id: params.delivery_id,
      owner: "fixture-owner", epoch: 1, status: "claimed", session_ref: "fixture-session",
      cursor_start: 2, cursor_end: 3, token: "synthetic-lease" });
    if (mode === "wrong_delivery") result.delivery_id += 1;
    if (mode === "missing_session") delete result.session_ref;
  }
  if (method === "transport_status") {
    const row = { delivery_id: 4, conversation_id: params.conversation_id, owner: "fixture-owner", epoch: 2,
      status: "claimed", turn_state: mode === "recorded" ? "recorded" : "reserved",
      session_ref: "codex:host:fixture", thread_id: mode === "recorded" ? "thread-1" : null,
      turn_id: mode === "recorded" ? "turn-1" : null, transport_token: "private-transport-token" };
    if (mode === "wrong_conversation") row.conversation_id = "f".repeat(32);
    if (mode === "missing_owner") delete row.owner;
    if (mode === "bad_epoch") row.epoch = 0;
    if (mode === "missing_transport_token") delete row.transport_token;
    if (mode === "bad_turn_identity") row.turn_id = "turn-1";
    if (mode === "terminal_transport") row.turn_state = "completed";
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { conversation_id: params.conversation_id, deliveries: mode === "duplicate_delivery" ? [row, row] : [row] });
  }
  if (method === "reserve_turn") {
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { delivery_id: params.delivery_id, turn_state: mode === "already_recorded" ? "recorded" : "reserved",
      session_ref: "codex:host:fixture", already_reserved: mode === "already_recorded" });
    if (mode === "wrong_delivery") result.delivery_id += 1;
    if (mode === "missing_session") delete result.session_ref;
    if (mode === "bad_reservation") result.turn_state = "recorded";
  }
  if (method === "record_turn") {
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { delivery_id: params.delivery_id, turn_state: "recorded", thread_id: "thread-1", turn_id: params.turn_id });
    if (mode === "wrong_delivery") result.delivery_id += 1;
    if (mode === "wrong_turn") result.turn_id = "other-turn";
    if (mode === "missing_thread") delete result.thread_id;
  }
  if (method === "finish_turn") {
    Object.keys(result).forEach(key => delete result[key]);
    Object.assign(result, { delivery_id: params.delivery_id, turn_state: params.status });
    if (mode === "wrong_delivery") result.delivery_id += 1;
    if (mode === "wrong_status") result.turn_state = "failed";
  }
  if (method === "inbox_claim") Object.assign(result, { status: "claimed", delivery_id: 4,
    owner: "fixture-owner", epoch: 1, token: mode === "missing_token" ? undefined : "synthetic-lease",
    cursor_start: 2, cursor_end: mode === "bad_range" ? 1 : 3 });
  if (method === "events") Object.assign(result, { events: [{ cursor: mode === "bad_cursor" ? 3 : 1 }],
    next_cursor: mode === "missing_cursor" ? undefined : 1, has_more: false });
  if (method === "inbox_status" && ["long_history", "bad_history_tail"].includes(mode)) {
    result.deliveries = Array.from({length: 40}, (_, i) => ({ ...result.deliveries[0], delivery_id: i + 1,
      cursor_start: i + 1, cursor_end: i + 1, status: i === 39 ? "pending" : "skipped",
      session_ref: i === 39 ? "fixture-session" : null }));
    if (mode === "bad_history_tail") result.deliveries[39].cursor_end = 0;
  }
  if (method === "transport_status" && mode === "long_history")
    result.deliveries = Array.from({length: 17}, (_, i) => ({ ...result.deliveries[0], delivery_id: i + 1 }));
  if (method === "inbox_status" && mode === "null_session") result.deliveries[0].session_ref = null;
  if (method === "complete") {
    result.decision = mode === "wrong_decision" ? "draft" : params.decision;
    if (mode === "wrong_app") result.application_id = "other_app";
    if (mode === "no_app") delete result.application_id;
    if (mode === "missing_request") delete result.request_id;
    if (mode === "extra_request") result.request_id = "fixture_app.extra";
  }
  if (method === "complete") Object.assign(result, {
    status: { skip: "skipped", defer: "deferred", draft: "draft", reply: "replied" }[params.decision] });
  if (method === "complete" && mode === "wrong_delivery") result.delivery_id += 1;
  if (method === "complete" && mode === "wrong_status") result.status = "deferred";
  process.stdout.write(JSON.stringify({ protocol_version: 1, id: "fixture-correlation", ok: true, result }));
}

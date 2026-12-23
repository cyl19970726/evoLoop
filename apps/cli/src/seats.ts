import { randomUUID } from "node:crypto";
import { seatAssignRequest, seatRegisterRequest, seatSendRequest } from "@evoloop/contracts/seats";
import { ApiClient, CliApiError } from "./client.js";
import { ReceiptError } from "./receipts.js";

export const seatHelp = [
  "seat list --project UUID (every seat: its Role, current main Session, whether it takes messages now and how many words wait)",
  "seat show SEAT_UUID --project UUID [--before SEQ --limit 1..20] (the chat by tenure, newest first; read each Session with work timeline)",
  "seat register --project UUID --role ROLE_UUID --name TEXT [--session SESSION_UUID] --reason TEXT [--seat UUID --operation UUID]",
  "seat preview SEAT_UUID --session SESSION_UUID --project UUID (read only: what would move and what the new Session lacks)",
  "seat assign SEAT_UUID --session SESSION_UUID --expected SEQ --reason TEXT --project UUID [--operation UUID] (change the main Session; refused for team.yml members: edit the member's sessionId and team apply)",
  "seat send SEAT_UUID --project UUID (--content TEXT | --file TEXT_FILE | --stdin) [--when interject|queue] [--context-task UUID --context-revision UUID] [--message UUID --operation UUID]",
  "seat held SEAT_UUID --project UUID (words not sent yet); seat unconfirmed SEAT_UUID --project UUID (interjections nothing has confirmed); seat message SEAT_UUID MESSAGE_UUID --project UUID",
  "seat cancel SEAT_UUID MESSAGE_UUID --version N --reason TEXT --project UUID [--operation UUID] (only words still held)",
  "seat work SEAT_UUID --project UUID [--seq N --cursor CURSOR --limit 1..100] (the Task work of one tenure)",
  "seat plan --project UUID; seat apply --hash SHA256 --project UUID [--operation UUID] (register seats from team.yml and its history; plan writes nothing)",
];

export interface SeatCli {
  words: string[];
  client: ApiClient;
  projectId: string;
  option(name: string): string | undefined;
  /** Refuses a wrong number of words or an option the command does not take. */
  only(words: number, options: string[]): void;
  uuid(value: string | undefined, label: string): string;
  usage(message: string): Error;
  body(file: string | undefined, content: string | undefined): Promise<string>;
  diagnostic(value: unknown): void;
}

export async function seatCommand(cli: SeatCli): Promise<unknown> {
  const { client, option, only, uuid, usage, words } = cli;
  const verb = words[1];
  const base = () => `/api/projects/${cli.projectId}`;
  const seat = () => `${base()}/seats/${uuid(words[2], "Seat")}`;
  const number = (name: string, required = false) => {
    const value = option(name);
    if (value === undefined && !required) return undefined;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw usage(`--${name} must be a whole number.`);
    return parsed;
  };
  const query = (values: Record<string, string | number | undefined>) => {
    const entries = Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]);
    return entries.length ? `?${new URLSearchParams(entries)}` : "";
  };
  const need = (name: string) => option(name) ?? (() => { throw usage(`--${name} is required.`); })();
  const operation = () => option("operation") ? uuid(option("operation"), "Operation") : randomUUID();
  /** The service answers a repeat of the same IDs from what it saved, so an unknown result is repeated, never re-sent under new IDs. */
  const write = async (path: string, body: object, ids: Record<string, string>) => {
    cli.diagnostic({ ...ids, note: "keep these IDs: if the outcome is unknown, repeat this command with them" });
    try { return await client.post(path, body); }
    catch (error) {
      if (error instanceof CliApiError && error.unconfirmed)
        throw new ReceiptError("RESULT_UNCONFIRMED", "The result is unknown. Repeat this command with the same IDs; do not send again under new ones.", ids);
      throw error;
    }
  };
  const projectOnly = ["project"];
  switch (verb) {
    case "list": only(2, projectOnly); return client.get(`${base()}/seats`);
    case "show": only(3, ["project", "before", "limit"]);
      return client.get(`${seat()}${query({ beforeSeq: number("before"), limit: number("limit") })}`);
    case "register": {
      only(2, ["project", "role", "name", "session", "reason", "seat", "operation"]);
      const operationId = operation(), seatId = option("seat") ? uuid(option("seat"), "Seat") : randomUUID();
      const body = seatRegisterRequest.parse({ operationId, seatId, roleId: uuid(option("role"), "Role"), name: need("name"),
        ...(option("session") ? { sessionId: uuid(option("session"), "Session") } : {}), reason: need("reason") });
      return write(`${base()}/seats`, body, { seatId, operationId });
    }
    case "preview": only(3, ["project", "session"]);
      return client.get(`${seat()}/succession${query({ sessionId: uuid(option("session"), "Session") })}`);
    case "assign": {
      only(3, ["project", "session", "expected", "reason", "operation"]);
      const operationId = operation();
      const body = seatAssignRequest.parse({ operationId, sessionId: uuid(option("session"), "Session"),
        expectedSeq: number("expected", true), reason: need("reason") });
      return write(`${seat()}/tenures`, body, { operationId });
    }
    case "send": {
      only(3, ["project", "content", "file", "stdin", "when", "context-task", "context-revision", "message", "operation"]);
      const task = option("context-task"), revision = option("context-revision");
      if (!!task !== !!revision) throw usage("Give --context-task and --context-revision together.");
      const operationId = operation(), messageId = option("message") ? uuid(option("message"), "Message") : randomUUID();
      const body = seatSendRequest.parse({ operationId, messageId, content: await cli.body(option("file"), option("content")),
        ...(task ? { context: { taskId: uuid(task, "Context Task"), taskRevisionId: uuid(revision, "Context revision") } } : {}),
        ...(option("when") ? { whenBusy: option("when") } : {}) });
      return write(`${seat()}/messages`, body, { messageId, operationId });
    }
    case "held": case "unconfirmed": only(3, projectOnly); return client.get(`${seat()}/messages?state=${words[1]}`);
    case "message": only(4, projectOnly); return client.get(`${seat()}/messages/${uuid(words[3], "Message")}`);
    case "cancel": {
      only(4, ["project", "version", "reason", "operation"]);
      const operationId = operation();
      return write(`${seat()}/messages/${uuid(words[3], "Message")}/cancel`,
        { operationId, expectedVersion: number("version", true), reason: need("reason") }, { operationId });
    }
    case "work": only(3, ["project", "seq", "cursor", "limit"]);
      return client.get(`${seat()}/work${query({ seq: number("seq"), cursor: option("cursor"), limit: number("limit") })}`);
    case "plan": only(2, projectOnly); return client.get(`${base()}/seat-plan`);
    case "apply": {
      only(2, ["project", "hash", "operation"]);
      const operationId = operation();
      return write(`${base()}/seat-plan`, { operationId, hash: need("hash") }, { operationId });
    }
    default: throw usage("Use seat list, show, register, preview, assign, send, held, message, cancel, work, plan or apply.");
  }
}

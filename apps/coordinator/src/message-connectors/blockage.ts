import type { ConnectorBlockage } from "@evoloop/contracts/message-connectors";

/** A public reason plus a fixed diagnostic. Payloads and gateway receipts stay private. */
export class ConnectorIngressError extends Error {
  constructor(readonly reason: ConnectorBlockage["reason"], message: string) {
    super(message);
  }
}

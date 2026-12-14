import type { ConnectorRouteRecord } from "@evoloop/contracts/message-connectors";
import type { ConnectorIngressPumpDeps } from "./pump.js";
import { ConnectorIngressError } from "./blockage.js";

export async function readInbox(gateway: ConnectorIngressPumpDeps["gateway"], route: ConnectorRouteRecord,
  requirePaging: boolean): Promise<Record<string, unknown>[]> {
  const conversation_id = route.source.conversationId;
  const deliveries: Record<string, unknown>[] = [];
  let after = 0;
  while (true) {
    let page = await gateway.call("inbox_status", { conversation_id, after_delivery_id: after, limit: 200 });
    // Older gateways reject pagination before reading. Legacy routes may still use their bounded client response.
    if (!requirePaging && after === 0 && page.state === "rejected"
      && ["invalid_params", "invalid_request", "backend_unavailable"].includes(page.code))
      page = await gateway.call("inbox_status", { conversation_id });
    if (page.state !== "ok") throw new ConnectorIngressError("inbox_unavailable", "wx inbox status could not be read");
    const { result } = page;
    if (result.conversation_id !== conversation_id || result.owner !== route.owner || result.epoch !== route.epoch
      || !Array.isArray(result.deliveries))
      throw new ConnectorIngressError("inbox_unavailable", "wx inbox status identity is unconfirmed");
    const rows = result.deliveries as Record<string, unknown>[];
    if (rows.some(row => !row || typeof row !== "object" || Array.isArray(row)))
      throw new ConnectorIngressError("inbox_unavailable", "wx inbox contains an invalid delivery");
    const next = result.next_after_delivery_id;
    if (!requirePaging && after === 0 && result.has_more === undefined && next === undefined) return rows;
    let last = after;
    for (const row of rows) {
      const id = row.delivery_id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= last)
        throw new ConnectorIngressError("inbox_unavailable", "wx inbox page delivery IDs did not advance");
      last = id;
    }
    if (typeof result.has_more !== "boolean" || next !== last || (result.has_more && last === after))
      throw new ConnectorIngressError("inbox_unavailable", "wx inbox page cursor did not advance or match its rows");
    deliveries.push(...rows);
    if (!result.has_more) return deliveries;
    after = last;
  }
}

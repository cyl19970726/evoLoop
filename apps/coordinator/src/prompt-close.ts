import type { Socket } from "node:net";
import type { FastifyInstance } from "fastify";

/**
 * Lets the service stop as soon as its last request is answered. On close Node hangs up only the connections that are idle at that moment. Two kinds
 * stay open: one that has not sent a request yet (a browser opens these ahead of use), for as long as the client likes, and one whose request is
 * answered during the close, for the whole keep-alive time (72 seconds). Requests in progress are not touched: their connection goes after the answer.
 * Event streams and long polls count as requests in progress; their routes end them in their own preClose hook.
 */
export function closeConnectionsPromptly(app: FastifyInstance): void {
  /** Requests in progress on each open connection. */
  const open = new Map<Socket, number>();
  let closing = false;
  app.server.on("connection", socket => {
    if (closing) { socket.destroy(); return; }
    open.set(socket, 0);
    socket.once("close", () => open.delete(socket));
  });
  // First, so that a request counts before any handler can answer it.
  app.server.prependListener("request", ({ socket }, response) => {
    open.set(socket, (open.get(socket) ?? 0) + 1);
    response.once("close", () => {
      const left = (open.get(socket) ?? 1) - 1;
      if (open.has(socket)) open.set(socket, left);
      if (closing && left === 0) socket.destroySoon(); // Sends what is still buffered, then hangs up.
    });
  });
  // The client is told, so it does not send its next request into a connection that is about to go.
  app.addHook("onSend", async (_request, reply) => { if (closing) reply.header("connection", "close"); });
  app.addHook("preClose", async () => {
    closing = true;
    for (const [socket, requests] of open) if (requests === 0) socket.destroy();
  });
}

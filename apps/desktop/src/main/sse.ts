/** Reads Server-Sent Events off a response body: yields the `data` of each event. `onBytes` is called for anything that arrives, keep-alives included. */
export async function* sseData(body: ReadableStream<Uint8Array>, onBytes: () => void = () => undefined, maxEvent = 8 * 1024 * 1024): AsyncGenerator<string> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let rest = "", data: string[] = [], size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      onBytes();
      rest += decoder.decode(value, { stream: true });
      let from = 0;
      for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n", from)) {
        const line = rest.slice(from, rest[at - 1] === "\r" && at > from ? at - 1 : at);
        from = at + 1;
        if (line === "") { if (data.length) yield data.join("\n"); data = []; size = 0; continue; }
        if (line.startsWith("data:")) { const part = line.slice(line[5] === " " ? 6 : 5); data.push(part); size += part.length; }
      }
      rest = rest.slice(from);
      if (size + rest.length > maxEvent) throw new Error("an event is too large");
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

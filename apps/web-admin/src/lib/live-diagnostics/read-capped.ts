// A response body read as text, at most `maxBytes`: counts the bytes as they
// arrive and cancels the stream past the cap. Never trusts Content-Length
// (a node or Loki may stream without one).

export class TooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`answer is over ${maxBytes} bytes`);
  }
}

export async function readTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new TooLargeError(maxBytes);
    }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join("");
}

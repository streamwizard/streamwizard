import type { z } from "zod";

// An answer of Loki or an OBS node, read up to a limit: counts the bytes as they
// arrive and cancels the stream past the limit. Content-Length isn't used, a
// streamed answer has none.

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
      throw new Error(`answer is over ${maxBytes} bytes`);
    }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join("");
}

/** JSON of a known shape. The error of an answer that isn't one says only that: a parser's own error quotes the text. */
export async function readJsonCapped<T>(res: Response, maxBytes: number, schema: z.ZodType<T>): Promise<T> {
  const text = await readTextCapped(res, maxBytes);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("answer isn't JSON");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new Error("answer has another shape than expected");
  return parsed.data;
}

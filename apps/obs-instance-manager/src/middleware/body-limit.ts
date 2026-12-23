import type { Context, Next } from "hono";
import { bodyLimit as limitBody } from "hono/body-limit";
import { MAX_REQUEST_BODY_BYTES } from "@/utils/constants";

// Media uploads (POST /instances/:id/files) legitimately exceed the 10MB cap
// -- they stream large assets to disk and enforce their own per-file/quota
// limits in services/storage/media-receive.ts. Every other route stays bounded, also
// when the body comes without a Content-Length.
const MEDIA_UPLOAD_PATH = /^\/instances\/[^/]+\/files$/;

const limitJsonBody = limitBody({
  maxSize: MAX_REQUEST_BODY_BYTES,
  onError: (c) => c.json({ error: "Request body too large" }, 413),
});

export async function bodyLimit(c: Context, next: Next) {
  const isMediaUpload = c.req.method === "POST" && MEDIA_UPLOAD_PATH.test(c.req.path);
  return isMediaUpload ? next() : limitJsonBody(c, next);
}

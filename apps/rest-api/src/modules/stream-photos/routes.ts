import { PhonePhotoProblemSchema } from "@repo/schemas/workflow-phone";
import { reportError } from "@repo/sentry";
import { photoEvent } from "@repo/workflows/events/photo";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { supabaseAuth } from "@/middleware/auth";
import { isWebp, MAX_PHOTO_BYTES, PhotoPieces } from "./photo-pieces";
import type { PhotoWait, SavePhotoResult } from "./save-photo";

/**
 * /api/stream-photos, for the StreamWizard Live app: a workflow asked the phone
 * for a photo. The phone sends it in pieces, or says why there is none, so the
 * workflow doesn't wait for nothing.
 */

type Deps = {
  /** The workflow that asked for this photo, or null. */
  wait(photoId: string): Promise<PhotoWait | null>;
  save(photo: { photoId: string; wait: PhotoWait; picture: Uint8Array }): Promise<SavePhotoResult>;
  handIn(userId: string, event: NeutralEvent): Promise<boolean>;
};

const PROBLEMS_PER_MINUTE = 60;
/** The phone sends about two a second. */
const PIECES_PER_MINUTE = 600;

const PieceSchema = z.object({ from: z.coerce.number().int().min(0), size: z.coerce.number().int().min(1).max(MAX_PHOTO_BYTES) });

/** The phone tries again after a 5xx or a 429, and drops the photo after another 4xx. */
const SAVE_STATUS = { no_room: 409, no_storage: 409, unavailable: 503 } as const satisfies Record<Exclude<SavePhotoResult, "ok">, number>;

export function createStreamPhotoRoutes(deps: Deps) {
  const limiter = new AttemptLimiter({ windowMs: 60_000 });
  const pieces = new PhotoPieces();
  const routes = new Hono();

  /** Seconds to wait before the next one, or null. */
  function tooMany(c: Context, key: string, limit: number): boolean {
    const wait = limiter.take([{ key, limit }]);
    if (wait !== null) c.header("Retry-After", String(wait));
    return wait !== null;
  }

  // `from`: where this piece starts; `size`: of the whole photo. Answers how much is in.
  routes.put("/:id", supabaseAuth(), async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (tooMany(c, `piece:${user.id}`, PIECES_PER_MINUTE)) return c.json({ error: "rate_limited" }, 429);
    const id = z.uuid().safeParse(c.req.param("id"));
    const query = PieceSchema.safeParse(c.req.query());
    if (!id.success || !query.success) return c.json({ error: "invalid_body" }, 400);
    const photoId = id.data;
    try {
      const { from, size } = query.data;
      // Somebody else's photo never gets here: the first piece makes sure of that, the later ones are of the same user.
      if (from === 0 && (await deps.wait(photoId))?.userId !== user.id) return c.json({ error: "not_found" }, 404);
      const added = pieces.add({ userId: user.id, photoId, from, size, bytes: new Uint8Array(await c.req.arrayBuffer()) });
      if (added === "busy") return c.json({ error: "busy" }, 503);
      if (added === "invalid") return c.json({ error: "invalid_body" }, 400);
      if (!added.photo) return c.json({ have: added.have, done: false });

      if (!isWebp(added.photo)) {
        pieces.forget(photoId);
        return c.json({ error: "not_webp" }, 422);
      }
      const wait = await deps.wait(photoId);
      if (wait?.userId !== user.id) return c.json({ error: "not_found" }, 404);
      const result = await deps.save({ photoId, wait, picture: added.photo });
      console.log(`[stream-photos] photo=${photoId} bytes=${size} waited=${wait.open} outcome=${result}`);
      if (result === "unavailable") return c.json({ error: result }, SAVE_STATUS[result]);
      pieces.forget(photoId);
      return result === "ok" ? c.json({ have: size, done: true }) : c.json({ error: result }, SAVE_STATUS[result]);
    } catch (error) {
      reportError(error, "stream-photos: photo", { userId: user.id });
      return c.json({ error: "failed" }, 500);
    }
  });

  routes.post("/:id/problem", supabaseAuth(), async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    if (tooMany(c, `problem:${user.id}`, PROBLEMS_PER_MINUTE)) return c.json({ error: "rate_limited" }, 429);
    const id = z.uuid().safeParse(c.req.param("id"));
    const body = PhonePhotoProblemSchema.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !body.success) return c.json({ error: "invalid_body" }, 400);
    try {
      const wait = await deps.wait(id.data);
      if (!wait?.open || wait.userId !== user.id) return c.json({ error: "not_found" }, 404);
      const event = photoEvent({ photoId: id.data, problem: body.data.problem, at: new Date() });
      if (!(await deps.handIn(user.id, event))) return c.json({ error: "unavailable" }, 503);
      return c.json({ ok: true }, 202);
    } catch (error) {
      reportError(error, "stream-photos: problem", { userId: user.id });
      return c.json({ error: "failed" }, 500);
    }
  });

  return routes;
}

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAgentKey } from "@repo/cms/agent/key";
import { AGENT_KEY_DAYS, AGENT_KEY_NAME_MAX, AGENT_KEYS_MAX } from "@repo/cms/agent/key-rules";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createCmsAgentKey, revokeCmsAgentKey } from "@repo/supabase/queries/cms/agent-keys";
import { logged } from "@/lib/admin-log/logged";
import { CmsError, parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { cmsIdSchema } from "@/schemas/cms";

// Keys for AI agents that prepare drafts through rest-api. An admin makes one
// for themselves only, and sees it once. Every admin can turn any key off:
// whoever notices a leak shouldn't have to wait for its owner.

const AGENTS_PATH = "/content/agents";

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Give the key a name, so you know later what it's for.")
    .max(AGENT_KEY_NAME_MAX, `Keep the name under ${AGENT_KEY_NAME_MAX} characters.`),
  days: z.literal(AGENT_KEY_DAYS, "Pick 7, 30 or 90 days."),
});

interface CreateKeyResult extends CmsActionResult {
  /** The key itself. It can't be asked for again. */
  key: string | null;
}

export async function createAgentKeyAction(input: { name: string; days: number }): Promise<CreateKeyResult> {
  try {
    const actor = await requireCmsAdmin();
    const { name, days } = parseCmsInput(createSchema, input);
    const { key, publicId, hash } = createAgentKey();
    const { error } = await logged(actor, "cms.create-agent-key", { target: publicId }, () =>
      createCmsAgentKey(supabaseAdmin, { userId: actor, name, publicId, keyHash: hash, days }),
    );
    if (error?.message === "cms_agent_too_many_keys")
      throw new CmsError(`You have ${AGENT_KEYS_MAX} keys that work. Turn one off first.`);
    if (error) throw error;
    revalidatePath(AGENTS_PATH);
    return { error: null, key };
  } catch (error) {
    return { ...toCmsActionError(error, "create agent key", "Couldn't make a key. Try again?"), key: null };
  }
}

export async function revokeAgentKeyAction(rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(cmsIdSchema("That key doesn't exist anymore."), rawId);
    const { error } = await logged(actor, "cms.revoke-agent-key", { target: id }, () => revokeCmsAgentKey(supabaseAdmin, id));
    if (error) throw error;
    revalidatePath(AGENTS_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "revoke agent key", "Couldn't turn that key off. Try again?");
  }
}

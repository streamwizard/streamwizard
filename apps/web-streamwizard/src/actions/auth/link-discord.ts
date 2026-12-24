"use server";

import { redirect } from "next/navigation";
import { countActionError, reportActionError } from "@/lib/action-error";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getDiscordIntegrationByUserId } from "@repo/supabase/queries/users/user";
import { getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { assignRole, DiscordMemberNotFoundError } from "@/server/discord/roles";
import { dropDiscordLink } from "@/server/discord/unlink";
import { env } from "@/lib/env";
import { reportAndRedirect } from "@/lib/report-redirect";
import { safeNextPath } from "@repo/supabase/auth/safe-next-path";
import { tryAuthContext } from "@/lib/auth";
import { nextPathSchema } from "@/schemas/auth";

function failAndRedirect(error: unknown, destination = "/error"): never {
  countActionError(error, "discord-link");
  reportAndRedirect(error, destination);
}

export async function linkDiscord(next?: string) {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");
  const { supabase } = ctx;
  const parsedNext = nextPathSchema.safeParse(next);

  const headersList = await headers();
  const origin = headersList.get("origin");
  // Only relative, same-origin paths are allowed through — the callback
  // route re-validates this too, but reject early so we never embed an
  // attacker-controlled absolute/protocol-relative URL in the redirect chain.
  const safeNext = parsedNext.success ? safeNextPath(parsedNext.data) : null;
  const redirectTo = `${origin}/auth/callback/discord${safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""}`;

  const { error, data } = await supabase.auth.linkIdentity({
    provider: "discord",
    options: {
      redirectTo,
      // The Verified Member role is granted directly by the bot (see
      // server/discord/roles.ts) once we have the user's Discord ID, so we
      // only need enough scope to link the identity.
      scopes: "identify",
    },
  });

  if (error) {
    failAndRedirect(error, "/error?code=discord_link");
  }

  redirect(data.url);
}

// Re-grants the Verified Member role for an already-linked account, e.g. if
// it was removed manually or never landed (no OAuth needed — the role is
// assigned directly via the bot, see server/discord/roles.ts).
export async function reassignDiscordRole() {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");
  const { supabase, user } = ctx;

  const { data: integration, error: integrationError } = await getDiscordIntegrationByUserId(supabase, user.id);
  if (integrationError || !integration?.discord_user_id) {
    failAndRedirect(integrationError ?? new Error("reassignDiscordRole: no linked Discord integration"));
  }

  let settings: Awaited<ReturnType<typeof getGuildSettings>>;
  try {
    settings = await getGuildSettings(supabaseAdmin, env.DISCORD_GUILD_ID);
  } catch (error) {
    failAndRedirect(error);
  }
  if (settings?.verified_role_id) {
    try {
      await assignRole(integration.discord_user_id, settings.verified_role_id);
    } catch (roleErr) {
      if (roleErr instanceof DiscordMemberNotFoundError) {
        redirect("/dashboard/settings/integrations?discordRole=pending_membership");
      }
      reportActionError(roleErr, "discord-link.reassign-role");
      redirect("/dashboard/settings/integrations?discordRole=failed");
    }
  } else {
    console.log(`[discord/reassign] No verified_role_id configured for guild ${env.DISCORD_GUILD_ID}, skipping role grant.`);
  }

  revalidatePath("/dashboard/settings/integrations");
}

export async function unlinkDiscord() {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");
  const { supabase, user } = ctx;

  const { data: identitiesData, error: identitiesError } = await supabase.auth.getUserIdentities();
  if (identitiesError) {
    failAndRedirect(identitiesError);
  }

  // Every Discord account on it, so none of them can sign in afterwards.
  const discordIdentities = identitiesData.identities.filter((identity) => identity.provider === "discord");

  // Supabase refuses to remove a user's last identity (you can't be left with
  // no way to log in), and throws if we try. Check up front instead of
  // attempting the unlink and bouncing the user to a generic error page.
  if (discordIdentities.length > 0 && discordIdentities.length === identitiesData.identities.length) {
    redirect("/dashboard/settings/integrations?discordRole=unlink_blocked");
  }

  for (const identity of discordIdentities) {
    const { error: unlinkError } = await supabase.auth.unlinkIdentity(identity);
    if (unlinkError) {
      failAndRedirect(unlinkError);
    }
  }

  try {
    await dropDiscordLink(supabase, user);
  } catch (error) {
    failAndRedirect(error);
  }

  revalidatePath("/dashboard/settings", "layout");
}

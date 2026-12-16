import { UserPreferencesForm } from "@/components/settings/user-preferences-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { getAuthContext } from "@/lib/auth";
import { getDiscordIntegrationByUserId, getUserPreferences } from "@repo/supabase/queries/users/user";
import { getMarketingConsent } from "@repo/supabase/queries/users/marketing-consents";
import { MarketingEmailSetting } from "@/components/marketing-consent/marketing-email-setting";

export default async function page() {
  const { supabase, user } = await getAuthContext();
  const [userPreferences, { data: discord }, marketingConsent] = await Promise.all([
    getUserPreferences(supabase),
    getDiscordIntegrationByUserId(supabase, user.id),
    getMarketingConsent(supabase, user.id),
  ]);

  return (
    <div className="flex w-full flex-col gap-6">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>User Preferences</CardTitle>
          <CardDescription>Update your user preferences</CardDescription>
        </CardHeader>
        <CardContent className="w-full">
          <UserPreferencesForm UserPreferences={userPreferences} discordLinked={Boolean(discord?.discord_username)} />
        </CardContent>
      </Card>
      <Card className="w-full">
        <CardHeader>
          <CardTitle>Email</CardTitle>
          <CardDescription>What we may send you besides emails about your account</CardDescription>
        </CardHeader>
        <CardContent className="w-full">
          <MarketingEmailSetting initialOptIn={marketingConsent?.email_opt_in ?? null} />
        </CardContent>
      </Card>
    </div>
  );
}

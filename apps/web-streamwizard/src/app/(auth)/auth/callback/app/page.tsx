import type { Metadata } from "next";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { StreamWizardLogo } from "@/components/shared/streamwizard-logo";
import { signInHandover } from "@/lib/live-app";

export const metadata: Metadata = {
  title: "Back to the app",
  robots: { index: false, follow: false },
};

/**
 * Where Twitch sign-in from the Android app ends when the phone opened the
 * browser instead of the app (lib/live-app.ts). The code in the address is
 * only passed on: the app that started the sign-in is the one that can use it.
 */
export default async function AppSignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const handover = signInHandover(await searchParams);

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="flex flex-col items-center gap-4 text-center">
          <StreamWizardLogo width={56} height={56} />
          <CardTitle className="text-2xl font-bold">
            {!handover ? "Nothing to sign in to here" : handover.failed ? "Twitch sign-in didn't finish" : "One more tap"}
          </CardTitle>
        </CardHeader>
        <CardContent className="text-center text-muted-foreground">
          {!handover ? (
            <p>This page belongs to the StreamWizard Live app. Open the app on your phone and sign in from there.</p>
          ) : handover.failed ? (
            <p>Go back to StreamWizard Live and try again from there.</p>
          ) : (
            <p>Twitch let you in. Go back to StreamWizard Live to finish signing in.</p>
          )}
        </CardContent>
        {handover && (
          <CardFooter>
            {/* ph-no-capture: the link holds the sign-in code. Autocapture and replays leave the button out. */}
            <Button asChild className="ph-no-capture w-full">
              <a href={handover.href}>Open StreamWizard Live</a>
            </Button>
          </CardFooter>
        )}
      </Card>
    </div>
  );
}

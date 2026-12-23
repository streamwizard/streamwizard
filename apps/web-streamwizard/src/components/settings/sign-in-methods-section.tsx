"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@repo/ui";
import { removeSignInMethod, signOutEverywhere } from "@/actions/auth/sign-in-methods";
import { IntegrationIcon } from "@/components/settings/integration-icon";
import { useActionTransition } from "@/hooks/use-action-transition";
import { formatDate } from "@/lib/format";
import type { SignInMethod } from "@/lib/settings/sign-in-methods";

const LOCKED_COPY: Record<NonNullable<SignInMethod["locked"]>, string> = {
  channel: "Your channel belongs to this one, so it stays.",
  last: "Your only way in, so it stays.",
};

function MethodIcon({ provider }: { provider: string }) {
  if (provider === "twitch" || provider === "discord") return <IntegrationIcon provider={provider} />;
  return (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
      <KeyRound className="size-5 text-muted-foreground" aria-hidden="true" />
    </div>
  );
}

export function SignInMethodsSection({ methods }: { methods: SignInMethod[] }) {
  const [removing, setRemoving] = useState<SignInMethod | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [isPending, startTransition] = useActionTransition();

  const remove = (method: SignInMethod) =>
    startTransition(async () => {
      const { error } = await removeSignInMethod(method.id);
      setRemoving(null);
      if (error) toast.error(error);
      else toast.success(`Removed. ${method.name ?? method.label} can't sign in here any more.`);
    }, "We didn't get an answer. Reload the page to see if it's gone.");

  const signOut = () =>
    startTransition(async () => {
      const result = await signOutEverywhere();
      setSigningOut(false);
      if (result?.error) toast.error(result.error);
    }, "We didn't get an answer. Reload the page to see if you're signed out.");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign-in methods</CardTitle>
        <CardDescription>
          Every account that can open this dashboard. See one that isn&apos;t yours? Remove it, then sign out everywhere.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <ul className="divide-y">
          {methods.map((method) => (
            <li key={method.id} className="flex flex-wrap items-center gap-4 py-3 first:pt-0 last:pb-0">
              <MethodIcon provider={method.provider} />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate text-sm font-medium">
                  {method.label}
                  {method.name ? ` · ${method.name}` : ""}
                </p>
                <p className="text-sm text-muted-foreground">
                  {[
                    method.addedAt && `Added ${formatDate(method.addedAt)}`,
                    method.lastUsedAt && `last used ${formatDate(method.lastUsedAt)}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </p>
                {method.locked && <p className="text-sm text-muted-foreground">{LOCKED_COPY[method.locked]}</p>}
              </div>
              {!method.locked && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isPending}
                  aria-label={`Remove ${method.label}${method.name ? ` ${method.name}` : ""}`}
                  onClick={() => setRemoving(method)}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>

        <Button variant="outline" disabled={isPending} onClick={() => setSigningOut(true)}>
          Sign out everywhere
        </Button>
      </CardContent>

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.label ?? "this sign-in method"}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.name ?? "That account"} can&apos;t sign in here any more. Whoever is signed in right now stays
              signed in, until you sign out everywhere.
              {removing?.provider === "discord" && " If it's your linked Discord, you also lose your role in our server."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending}
              onClick={(e) => {
                e.preventDefault();
                if (removing) remove(removing);
              }}
            >
              {isPending ? "Removing…" : "Remove it"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={signingOut} onOpenChange={setSigningOut}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out everywhere?</AlertDialogTitle>
            <AlertDialogDescription>
              Every browser and phone on your account gets signed out, this one too. Live from your phone right now? Do
              this after the stream. Your overlays in OBS keep working.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Not now</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending}
              onClick={(e) => {
                e.preventDefault();
                signOut();
              }}
            >
              {isPending ? "Signing out…" : "Sign out everywhere"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

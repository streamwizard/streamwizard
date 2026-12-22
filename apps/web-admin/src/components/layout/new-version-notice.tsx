"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { env } from "@/lib/env";
import { fetchServerVersion, isOtherVersion } from "@/lib/server-version";

/**
 * Tells an open tab that a newer admin is live. Asks when the tab gets focus
 * (at most once a minute) and every 15 minutes. It never reloads by itself, and
 * the button is a normal reload: the browser still asks first when an editor
 * has unsaved text (hooks/use-autosave).
 */
export function NewVersionNotice() {
  const { data } = useSWR("/api/version", fetchServerVersion, {
    refreshInterval: 15 * 60_000,
    refreshWhenHidden: false,
    focusThrottleInterval: 60_000,
    keepPreviousData: true,
  });
  const isNew = isOtherVersion(env.APP_BUILD_ID, data);

  useEffect(() => {
    if (!isNew) return;
    toast("A new version of the admin is out.", {
      id: "new-version",
      description: "Save your changes, then reload.",
      duration: Infinity,
      action: {
        label: "Reload",
        onClick: (event) => {
          // Keeps the notice up when the browser asks first and the answer is "stay".
          event.preventDefault();
          window.location.reload();
        },
      },
    });
  }, [isNew]);

  return null;
}

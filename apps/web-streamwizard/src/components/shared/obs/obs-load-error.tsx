"use client";

import { AlertTriangle, RotateCw } from "lucide-react";
import { Button, Card, CardContent } from "@repo/ui";

type ObsLoadErrorProps = {
  message: string;
  onRetry: () => void;
};

/**
 * Shown when we couldn't find out how the user's Cloud OBS is doing, or how to
 * reach it. Not the same as offline: the container may be running, so there is
 * nothing to start or launch here, only another look.
 */
export function ObsLoadError({ message, onRetry }: ObsLoadErrorProps) {
  return (
    <Card role="alert">
      <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
        <AlertTriangle className="h-6 w-6 text-destructive" />
        <p className="text-sm">{message}</p>
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCw className="h-3.5 w-3.5 mr-1.5" />
          Try again
        </Button>
      </CardContent>
    </Card>
  );
}

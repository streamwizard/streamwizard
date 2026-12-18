"use client";

import { useTransition } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { getDiagnosticsDownloadUrl } from "@/actions/live-diagnostics/download";

/** Asks for a 5-minute signed link and opens it; the browser saves the gzip file. */
export function DownloadFileButton({ diagnosticsRef, name }: { diagnosticsRef: string; name: string }) {
  const [pending, startTransition] = useTransition();

  const download = () =>
    startTransition(async () => {
      const { data, error } = await getDiagnosticsDownloadUrl({ ref: diagnosticsRef, name });
      if (error || !data) {
        toast.error(error ?? "Couldn't make a download link. Try again.");
        return;
      }
      window.location.assign(data);
    });

  return (
    <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={download} disabled={pending} aria-label={`Download ${name}`}>
      <Download aria-hidden />
      Download
    </Button>
  );
}

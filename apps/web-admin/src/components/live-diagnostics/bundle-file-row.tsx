"use client";

import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { downloadBundleFileAction, viewBundleFileAction } from "@/actions/live-diagnostics/files";
import { ViewableRow, type TextPanelOptions } from "@/components/live-diagnostics/text-view";
import { useActionTransition } from "@/hooks/use-action-transition";

/** Asks for a 5-minute signed link and opens it; the browser saves the gzip file. */
function DownloadFileButton({ diagnosticsRef, name }: { diagnosticsRef: string; name: string }) {
  const [pending, start] = useActionTransition();

  const download = () =>
    start(async () => {
      const { data, error } = await downloadBundleFileAction({ ref: diagnosticsRef, name });
      if (data === null) {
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

/** One file of a bundle: its details (`children`), View and Download. */
export function BundleFileRow({
  diagnosticsRef,
  name,
  viewer,
  children,
}: {
  diagnosticsRef: string;
  name: string;
  viewer?: TextPanelOptions;
  children: React.ReactNode;
}) {
  return (
    <ViewableRow
      label={name}
      viewer={viewer}
      load={() => viewBundleFileAction({ ref: diagnosticsRef, name })}
      download={<DownloadFileButton diagnosticsRef={diagnosticsRef} name={name} />}
    >
      {children}
    </ViewableRow>
  );
}

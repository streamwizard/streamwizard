"use client";

import { useMemo } from "react";
import { CustomWidgetIframe, buildWidgetSrcdoc, mergeFieldValues } from "@repo/ui/overlay";
import { env } from "@/lib/env";
import type { PendingEntry } from "@/types/widget-library";

/**
 * The submitted widget, running. Its scripts need the page's CSP nonce, which
 * only the browser can read, so the document must never be in the server's
 * markup: `CustomWidgetIframe` hands it to the frame once it is on the page.
 */
export function SubmissionPreview({ entry }: { entry: PendingEntry }) {
  const { srcdoc, fieldData } = useMemo(() => {
    const { html, js, extra_css, fields } = entry.source;
    const defaults = mergeFieldValues(fields, {});
    return {
      srcdoc: buildWidgetSrcdoc(html, js, extra_css, fields, defaults, undefined, env.NEXT_PUBLIC_ASSET_CDN_URL),
      fieldData: defaults,
    };
  }, [entry]);

  return (
    <CustomWidgetIframe
      srcdoc={srcdoc}
      fieldData={fieldData}
      className="absolute inset-0 h-full w-full"
      title={`Preview of ${entry.title}`}
    />
  );
}

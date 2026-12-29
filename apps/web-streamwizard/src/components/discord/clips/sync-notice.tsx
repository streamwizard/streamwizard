import Link from "next/link";
import { Notice } from "@/components/discord/notice";

/** What goes wrong while automatic clip sync is off, and where to turn it on. */
export function SyncNotice({ children }: { children: string }) {
  return (
    <Notice>
      <p data-record="true">
        {children}{" "}
        <Link href="/dashboard/settings/preferences" className="underline">
          Turn it on in your settings
        </Link>
        .
      </p>
    </Notice>
  );
}

import { DataDeletionContent } from "@/components/legal/data-deletion-content";
import { JsonLd } from "@/components/public/seo/json-ld";
import { absoluteUrl, breadcrumbSchema } from "@/lib/seo/seo";
import type { Metadata } from "next";

export const metadata: Metadata = {
  // Suffix comes from the root layout's title template.
  title: "Delete Your Data",
  description:
    "How to delete your StreamWizard account and data: from Settings → Account or by email. What gets removed, and what stays for how long.",
  alternates: { canonical: absoluteUrl("/data-deletion") },
};

export default function DataDeletionPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("Delete Your Data", "/data-deletion")} />
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <DataDeletionContent />
      </div>
    </div>
  );
}

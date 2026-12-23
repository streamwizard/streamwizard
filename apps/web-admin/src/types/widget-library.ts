import type { WidgetFieldSchema } from "@repo/ui/overlay";

/** A community widget submission waiting for review on /widget-library. */
export interface PendingEntry {
  id: string;
  title: string;
  description: string;
  tags: string[];
  created_at: string;
  /** Names the title, description, tags and source below; approving hands it back. */
  review_hash: string;
  /** The snapshot taken at submission: exactly what approval publishes. */
  source: {
    /** What the widget is called in the account of someone who installs it. */
    name: string;
    html: string;
    js: string;
    extra_css: string;
    fields: WidgetFieldSchema;
  };
}

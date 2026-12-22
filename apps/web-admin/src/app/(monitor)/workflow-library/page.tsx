import type { Json } from "@repo/supabase/types/supabase";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listSharedForReview } from "@repo/supabase/queries/workflows/shared";
import { type OutlineStep, outlineOf } from "@repo/workflows/library/outline";
import { SharedContentSchema } from "@repo/workflows/library/shared-content";
import type { Metadata } from "next";
import { PageHeader } from "@/components/shared/page/page-header";
import { ReviewCard } from "@/components/workflow-library/review-card";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = { title: "Workflow review" };
export const dynamic = "force-dynamic";

function stepsOf(id: string, raw: Json): OutlineStep[] | null {
  const content = SharedContentSchema.safeParse(raw);
  if (content.success) return outlineOf(content.data);
  reportError(content.error, "workflow-library.read", { id });
  return null;
}

export default async function WorkflowReviewPage() {
  const submissions = await listSharedForReview(supabaseAdmin);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Workflow review"
        description={
          submissions.length === 0
            ? "Nothing waiting. Workflows streamers share show up here first."
            : "Read every text and setting: approving puts all of it in the public library."
        }
      />
      <div className="max-w-3xl space-y-4">
        {submissions.map(({ id, submissionId, submittedAt, name, description, content, live, maker }) => (
          <ReviewCard
            key={submissionId}
            item={{
              id,
              submissionId,
              submitted: formatDate(submittedAt),
              name,
              description,
              maker,
              steps: stepsOf(id, content),
              live: live && { name: live.name, description: live.description, steps: stepsOf(id, live.content) ?? [] },
            }}
          />
        ))}
      </div>
    </div>
  );
}

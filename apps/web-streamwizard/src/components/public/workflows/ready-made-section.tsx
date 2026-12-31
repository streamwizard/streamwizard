import { STREAM_TEMPLATES, WORKFLOW_TEMPLATES } from "@repo/workflows/templates/templates";
import { FeatureSection } from "@/components/public/common/feature-section";
import { RevealGroup } from "@/components/public/common/reveal";
import { StepTile } from "@/components/shared/workflows/step-tile";

/** Straight from the product's own list, so a new ready-made workflow shows up here by itself. */
export function ReadyMadeSection() {
  return (
    <FeatureSection
      id="ready-made"
      section="workflows_ready_made"
      title="Start with one that already works."
      lede={`${WORKFLOW_TEMPLATES.length} ready-made workflows are waiting in your dashboard. Pick one, check the words, switch it on. These ${STREAM_TEMPLATES.length} are for your stream, the rest are for Discord.`}
    >
      <RevealGroup
        className="mx-auto grid max-w-5xl gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3"
        items={STREAM_TEMPLATES.map(({ slug, icon, name, description }) => ({
          node: (
            <div key={slug} className="flex items-start gap-4">
              <StepTile name={icon} />
              <div>
                <h3 className="font-semibold">{name}</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
              </div>
            </div>
          ),
        }))}
      />
    </FeatureSection>
  );
}

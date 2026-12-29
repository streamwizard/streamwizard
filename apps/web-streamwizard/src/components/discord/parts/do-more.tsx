import {
  discordHelpNewcomers,
  discordNewcomerOnStream,
  discordRandomWelcome,
  discordSoundButton,
  discordThankRaiders,
} from "@repo/workflows/templates/discord-templates";
import { templateCards, type WorkflowTemplate } from "@repo/workflows/templates/template";
import { TemplateLists } from "@/components/shared/workflows/template-lists";

/** The ready-made workflows that fit a page. */
const FITTING = {
  welcome: [discordRandomWelcome, discordNewcomerOnStream, discordHelpNewcomers],
  messages: [discordSoundButton, discordThankRaiders],
} satisfies Record<string, WorkflowTemplate[]>;

/** "Do more with this": workflows that go on where the page ends. They are made for this server. */
export function DoMore({ guildId, page }: { guildId: string; page: keyof typeof FITTING }) {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Do more with this</h2>
        <p className="text-muted-foreground text-sm" data-record="true">
          Ready-made workflows. Pick one and it opens so you can check it. It does nothing until you switch it on.
        </p>
      </div>
      <TemplateLists look="card" serverId={guildId} groups={[{ templates: templateCards(FITTING[page]) }]} />
    </section>
  );
}

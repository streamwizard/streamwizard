import { FeatureSection } from "@/components/public/common/feature-section";
import { Reveal } from "@/components/public/common/reveal";

/** The ready-made commands, grouped by who types them. All of them start switched off. */

const GROUPS = [
  {
    who: "Everyone",
    commands: [
      ["!commands", "Shows which commands there are"],
      ["!uptime, !title, !game", "How long you're live, your title and your game"],
      ["!followage, !accountage", "How long they follow you, and how old their account is"],
      ["!quote", "A random quote, or the one they ask for"],
      ["!lurk", "Thanks a lurker"],
      ["!socials, !discord", "Your own text. Write it first"],
      ["!join, !leave, !queue", "For your viewer queue"],
    ],
  },
  {
    who: "Mods",
    commands: [
      ["!settitle, !setgame", "Change your title or category"],
      ["!cmd", "Add, change or remove a command"],
      ["!addquote, !removequote", "Save a quote, or take one out"],
      ["!timer", "Switch a timer on or off"],
      ["!next, !setqueue", "Run the viewer queue"],
    ],
  },
] as const;

export function CommandTable() {
  return (
    <FeatureSection
      id="ready-made"
      section="commands_ready_made"
      title="Ready-made. Flip the switch."
      lede="All of these start off, so nothing answers twice if another bot already does it. Change the words of any of them."
    >
      <Reveal>
        <div className="mx-auto grid max-w-5xl gap-10 md:grid-cols-2 md:gap-14">
          {GROUPS.map(({ who, commands }) => (
            <div key={who}>
              <h3 className="text-lg font-semibold">{who}</h3>
              <dl className="mt-3 divide-y divide-white/[0.08] border-t border-white/[0.08]">
                {commands.map(([name, what]) => (
                  <div key={name} className="py-3.5">
                    <dt>
                      <code className="text-sm font-medium text-purple-200">{name}</code>
                    </dt>
                    <dd className="mt-1 text-sm text-muted-foreground">{what}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </Reveal>
    </FeatureSection>
  );
}

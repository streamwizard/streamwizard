import { SectionView } from "@/components/public/analytics/section-view";
import { CheckItem } from "@/components/public/common/check-item";
import { Reveal } from "@/components/public/common/reveal";
import { DeckSwitcherMock } from "@/components/public/cloud-obs/deck/deck-switcher-mock";
import { SwitcherFlow } from "@/components/public/cloud-obs/switcher/switcher-flow";

/*
 * The auto switcher, which is the reason most IRL streamers pay for anything.
 * The demo does the explaining, and the deck row underneath shows the same
 * place cards and frozen time from the phone.
 */

export function AutoSwitcherSection() {
  return (
    <section id="auto-switcher" className="scroll-mt-24 py-20">
      <SectionView section="auto_switcher" className="container mx-auto px-4">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <p className="font-mono text-xs tracking-widest text-purple-300 uppercase">The auto switcher</p>
          <h2 className="mt-3 text-3xl font-bold sm:text-4xl">
            You walk under a bridge. <br /> Chat gets a scene, not a frozen frame.
          </h2>
          <p className="mt-4 text-muted-foreground">
            The auto switcher judges your stream every second. When the picture freezes or stutters for longer than
            you set, it moves your cloud OBS to another scene. When the connection is good again, it goes back. It
            waits for your stream delay, so the switch lands when viewers see the problem. Here it is on a walk that
            goes wrong. Or grab a slider and break the picture yourself.
          </p>
        </div>

        <Reveal direction="scale">
          <SwitcherFlow />
        </Reveal>

        <div className="mt-20 grid grid-cols-1 items-start gap-10 lg:grid-cols-2 lg:gap-16">
          <Reveal direction="left" className="order-2 lg:order-1">
            <div className="mx-auto w-full max-w-[300px]">
              <DeckSwitcherMock />
            </div>
          </Reveal>
          <Reveal direction="right" className="order-1 lg:order-2">
            <h3 className="text-xl font-semibold">Change it from your pocket</h3>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              The deck has a Switcher tab with the same place cards and frozen time. This one is wired to the demo
              above, so what you tap here changes it live.
            </p>
            <ul className="mt-6 space-y-3">
              <CheckItem>
                Changes apply while you stream. The switcher picks them up within a second, and your stream does not
                restart.
              </CheckItem>
              <CheckItem>
                Pick where you are: Remote far from towns, where dead spots are normal. Fixed spot at home or in a
                venue, where a frozen picture stands out.
              </CheckItem>
              <CheckItem>
                When your sender reports its frame rate, a blocky picture that still moves stays on your live scene.
                Over SRT and SRTLA the frame rate is not known, so it goes by bitrate.
              </CheckItem>
              <CheckItem>Tap a scene on the deck and it goes on air. The switcher waits until you release it.</CheckItem>
            </ul>
          </Reveal>
        </div>

        <Reveal>
          <p className="mx-auto mt-14 max-w-2xl text-center text-sm text-muted-foreground">
            Scenes are tracked by their id inside OBS, not their name, so renaming a scene months later does not quietly
            break your switcher.
          </p>
        </Reveal>
      </SectionView>
    </section>
  );
}

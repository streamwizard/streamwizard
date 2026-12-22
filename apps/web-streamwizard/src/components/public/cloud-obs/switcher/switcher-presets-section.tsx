import { SectionView } from "@/components/public/analytics/section-view";
import { Reveal } from "@/components/public/common/reveal";
import { PresetTable } from "@/components/public/cloud-obs/switcher/preset-table";

/*
 * The numbers, printed. IRL streamers arrive here comparing settings, so
 * hiding them behind "smart defaults" reads as having something to hide.
 */

export function SwitcherPresetsSection() {
  return (
    <section className="py-20">
      <SectionView section="switcher_presets" className="container mx-auto px-4">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <h2 className="text-3xl font-bold sm:text-4xl">
            Four places. <br /> Or your own values.
          </h2>
          <p className="mt-4 text-muted-foreground">
            Pick where you are streaming and the switcher sets how patient it is. On the move is the default. Change
            the frozen time on its own, or every value under All values. Here are the numbers behind each place.
          </p>
        </div>

        <div className="mx-auto max-w-4xl">
          <Reveal>
            <PresetTable />
          </Reveal>

        </div>
      </SectionView>
    </section>
  );
}

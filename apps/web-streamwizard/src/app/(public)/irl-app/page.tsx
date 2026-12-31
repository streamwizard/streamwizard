import type { Metadata } from "next";
import { CheckItem } from "@/components/public/common/check-item";
import { FeatureSection } from "@/components/public/common/feature-section";
import { FootageCredit } from "@/components/public/common/footage-credit";
import { DiscordButton, HeroActions } from "@/components/public/common/hero-actions";
import { PageFaq } from "@/components/public/common/page-faq";
import { PageHero } from "@/components/public/common/page-hero";
import { IRL_APP_FAQ } from "@/components/public/irl-app/irl-app-faq";
import { SignalDemo } from "@/components/public/irl-app/signal-demo";
import { StreamPath } from "@/components/public/irl-app/stream-path";
import { JsonLd } from "@/components/public/seo/json-ld";
import { TrackedLink } from "@/components/shared/tracked-link";
import { docsLink, irlAppLink, productLinks } from "@/lib/constant";
import { env } from "@/lib/env";
import { absoluteUrl, breadcrumbSchema, faqPageSchema } from "@/lib/seo/seo";

/*
 * StreamWizard Live is in development, so this page stays out of search and out
 * of the menus. When people can test the app: drop `robots`, and add the page
 * to PUBLIC_ROUTES, llms.ts and the menus.
 */
export const metadata: Metadata = {
  title: "StreamWizard Live: IRL streaming app for Android",
  description:
    "An Android app for IRL streams on Twitch. It sends over Wi-Fi and mobile data at once, and your channel stays live when the signal drops. In development.",
  alternates: { canonical: absoluteUrl(irlAppLink) },
  robots: { index: false, follow: true },
};

const ON_THE_PHONE = [
  { title: "Your scenes", text: "Switch between them from the app. The first three are also in the notification on your lock screen." },
  { title: "Your chat", text: "Twitch chat with follows, subs, cheers and raids in it. You see it, your viewers don't." },
  { title: "Your workflows", text: "Buttons that set them off: a BRB text, a clip, or a sound effect you'll regret." },
  { title: "Privacy screen", text: "One tap hides the camera and mutes your mic. It stays on, even if the app crashes and starts again." },
] as const;

const NEEDS = ["An Android phone that streams in landscape", "A StreamWizard account with Cloud OBS, which is paid and invite only", "Mobile data, and Wi-Fi when there is some"] as const;
const NOT_YET = ["You can't download it yet, and we have no date", "No iPhone, no portrait and no external cameras", "Tested on a few Samsung phones, so yours may surprise us"] as const;

const UNTIL_THEN = [
  { href: `${docsLink}/irl/irl-pro`, cta: "docs_irl_pro", label: "Stream from Android today with IRL Pro" },
  { href: "/guides/keep-irl-stream-live-when-signal-drops", cta: "guide_signal", label: "Keep your stream live when the signal drops" },
  { href: productLinks.cloudObs, cta: "cloud_obs", label: "What Cloud OBS does" },
] as const;

export default function IrlAppPage() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("StreamWizard Live", irlAppLink)} />
      <JsonLd schema={faqPageSchema(IRL_APP_FAQ)} />

      <PageHero
        eyebrow="StreamWizard Live, in development"
        eyebrowClassName="text-purple-300"
        title={
          <>
            Your signal drops. <br /> Your stream stays.
          </>
        }
        lede="An Android app for IRL streams. It sends over Wi-Fi and mobile data at the same time, and when both are gone, your channel is still live."
      />
      <HeroActions
        main={{ discord: "irl_app_follow", label: "Follow it in Discord" }}
        second={{ label: "What works today", href: "#until-then", cta: "until_then" }}
        note="You can't download it yet. News goes in our Discord first."
      />
      <div className="container mx-auto mt-12 max-w-4xl px-4 md:mt-16">
        <SignalDemo cdnUrl={env.NEXT_PUBLIC_CDN_URL} />
        <FootageCredit section="irl_app_demo" />
      </div>

      <FeatureSection section="irl_app_path" title="Your phone isn't what's live. Your OBS is." lede="That's why a tunnel doesn't end your stream.">
        <StreamPath />
      </FeatureSection>

      <FeatureSection section="irl_app_controls" title="The buttons you need with one hand full." lede="The other hand is holding a kebab. We've seen the VODs.">
        <dl className="mx-auto grid max-w-4xl gap-x-12 gap-y-8 sm:grid-cols-2">
          {ON_THE_PHONE.map(({ title, text }) => (
            <div key={title}>
              <dt className="text-lg font-semibold">{title}</dt>
              <dd className="mt-1.5 leading-relaxed text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
      </FeatureSection>

      <FeatureSection section="irl_app_honest" title="What you need, and what it can't do.">
        <div className="mx-auto grid max-w-4xl gap-10 md:grid-cols-2">
          <div>
            <h3 className="text-lg font-semibold">You need</h3>
            <ul className="mt-4 space-y-3">
              {NEEDS.map((need) => (
                <CheckItem key={need}>{need}</CheckItem>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="text-lg font-semibold">Not now</h3>
            <ul className="mt-4 list-disc space-y-3 pl-5 text-sm text-muted-foreground marker:text-purple-300">
              {NOT_YET.map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          </div>
        </div>
      </FeatureSection>

      <PageFaq section="irl_app_faq" title="Before you leave the house." items={IRL_APP_FAQ} />

      <FeatureSection id="until-then" section="irl_app_until_then" title="Going out this weekend?" lede="Then don't wait for us. This works now.">
        <ul className="mx-auto max-w-2xl divide-y divide-white/[0.08] border-y border-white/[0.08]">
          {UNTIL_THEN.map(({ href, cta, label }) => (
            <li key={href}>
              <TrackedLink href={href} cta={cta} section="irl_app_until_then" className="block py-4 font-medium transition-colors hover:text-purple-300">
                {label}
              </TrackedLink>
            </li>
          ))}
        </ul>
        <p className="mt-10 text-center">
          <DiscordButton cta="irl_app_follow" section="irl_app_until_then">
            Follow it in Discord
          </DiscordButton>
        </p>
      </FeatureSection>
    </div>
  );
}

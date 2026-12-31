import { CONTENT_TYPES } from "@repo/cms/content-types";

export const discordInviteLink = "https://discord.streamwizard.org";
export const discordDocsLink = "https://docs.streamwizard.org/discord";
export const githubLink = "https://github.com/streamwizard/streamwizard";
export const twitchChannelLink = "https://twitch.tv/jochemwhite";

/**
 * The IRL streamer whose footage the cloud OBS demo plays. The scene previews
 * and the away screens' clip rotator are their streams, not stock video, so
 * the demo credits them where it runs.
 */
export const xpuduChannelLink = "https://twitch.tv/xpudu";

/**
 * The official StreamWizard profiles, in the order the header and footer show
 * them. Icons stay in the components: this file is imported from server-only
 * paths, so it must not pull in React.
 */
export const socialLinks = [
  { name: "Discord", href: discordInviteLink, cta: "discord" },
  { name: "GitHub", href: githubLink, cta: "github" },
  { name: "Twitch", href: twitchChannelLink, cta: "twitch" },
] as const;

// Hardcoded like the links above rather than read from NEXT_PUBLIC_DOCS_URL,
// which is optional in the env schema and so can be undefined at render time.
export const docsLink = "https://docs.streamwizard.org";
export const docsClipsLink = "https://docs.streamwizard.org/clips/overview";

/**
 * Public product pages, one per pillar. The home page links to these instead of
 * to the docs: a visitor who wants to know more about clips should land on the
 * clips page, not in the manual.
 */
export const productLinks = {
  cloudObs: "/cloud-obs",
  overlays: "/overlays",
  clips: "/clips",
  vods: "/vods",
  analytics: "/analytics",
} as const;

/**
 * The pricing page. Not in productLinks: that object is one entry per pillar,
 * and pricing is the page about all of them.
 */
export const pricingLink = "/pricing";

/** The guides, blog and Minecraft challenges indexes. */
export const contentLinks = {
  guides: CONTENT_TYPES.guide.basePath,
  blog: CONTENT_TYPES.blog.basePath,
  minecraftChallenges: CONTENT_TYPES.challenge.basePath,
} as const;

/** The workflows page, with the library of workflows streamers share. A shared one is at `/workflows/<name>`. */
export const workflowLibraryLink = "/workflows";

/**
 * The other pages about what StreamWizard does by itself, in chat and in
 * Discord. Not in productLinks: those are the platform pages, which the About
 * page draws as a pentagon.
 */
export const automationLinks = {
  chatCommands: "/chat-commands",
  viewerQueue: "/viewer-queue",
  discordBot: "/discord-bot",
} as const;

/** StreamWizard Live for Android. Out of search and out of the menus until people can test the app. */
export const irlAppLink = "/irl-app";

/**
 * Deep links for the cross-page doors. A band that names one section on another
 * page ("see the clips rotator") should land on that section, not on the top of
 * the page and a second scroll.
 *
 * Each id here lives on the target section's own `<section>` element, together
 * with `scroll-mt-24` so the sticky header does not cover the heading. Renaming
 * an id means renaming it in both places.
 */
export const productSectionLinks = {
  overlaysClipsRotator: "/overlays#clips-rotator",
  clipsLibrary: "/clips#clip-library",
  clipsFolders: "/clips#clip-folders",
  vodsTimeline: "/vods#vod-timeline",
  cloudObsAutoSwitcher: "/cloud-obs#auto-switcher",
  cloudObsIrlOverlays: "/cloud-obs#irl-overlays",
} as const;

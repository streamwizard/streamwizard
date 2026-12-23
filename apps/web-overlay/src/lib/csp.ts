import {
  CLIP_PLAYER_HOST,
  CLIP_VIDEO_HOST,
  WIDGET_CONNECT_HOSTS,
  WIDGET_IMAGE_HOSTS,
} from "@repo/schemas/widgets/content-hosts";

export interface OverlayCspOrigins {
  /**
   * This app's own public origin, needed in connect-src *by name*.
   *
   * `'self'` is not enough. Widget iframes are `srcdoc`, so they inherit this
   * policy, but a srcdoc document resolves `'self'` against its own URL
   * (`about:srcdoc`) rather than the embedder's origin — so `'self'` matches
   * nothing inside the iframe, and a widget calling same-origin /api/twitch or
   * /api/widgets/state is blocked. Naming the origin makes it match from both
   * the page and the iframe.
   */
  overlayUrl: string;
  assetCdnUrl: string;
  wsServerUrl: string;
}

/**
 * The content policy of the overlay page (next.config.ts). It also governs the
 * custom widgets on it: their iframes are `srcdoc`, so they inherit it. The
 * outside hosts come from the list all three web apps share.
 */
export function overlayCsp({ overlayUrl, assetCdnUrl, wsServerUrl }: OverlayCspOrigins): string {
  // Media-library uploads. Hardcoded host kept as a fallback for deployments that
  // don't set the env var; without the CDN here, alert sounds and videos fail to
  // play with no error a streamer would ever see.
  const mediaHosts = ["https://cdn.streamwizard.org", assetCdnUrl];

  const directives = [
    ["default-src 'self'"],
    ["script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com https://cdnjs.cloudflare.com"],
    ["style-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com"],
    // Google Fonts come through our own /api/fonts proxy (@repo/fonts), so
    // viewers never connect to Google. mediaHosts: fonts streamers upload to the
    // media library (SW-241).
    ["font-src 'self' data:", ...mediaHosts],
    ["img-src 'self' data: blob:", ...mediaHosts, ...WIDGET_IMAGE_HOSTS],
    // The clips widget plays Twitch's MP4s straight from Twitch; relaying them
    // through this server cost a clip's worth of bandwidth twice over.
    ["media-src 'self' blob: data:", ...mediaHosts, CLIP_VIDEO_HOST],
    ["frame-src 'self'", CLIP_PLAYER_HOST],
    // mediaHosts is here as well as in media-src: the per-widget <meta> policy
    // allows the asset CDN in connect-src, so a widget may fetch() an upload
    // rather than only pointing a tag at it. Same srcdoc reasoning as overlayUrl.
    ["connect-src 'self'", overlayUrl, ...mediaHosts, ...WIDGET_CONNECT_HOSTS, wsServerUrl],
  ];
  return directives.map((sources) => sources.filter(Boolean).join(" ")).join("; ");
}

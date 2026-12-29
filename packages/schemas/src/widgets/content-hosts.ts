/**
 * The outside hosts overlay widgets load from. The content policies of all
 * three web apps take their hosts from here: web-overlay (what runs on stream),
 * web-streamwizard (the editor and the widget previews) and web-admin (the
 * previews of the widget review). Custom widgets run in a srcdoc iframe, which
 * inherits the policy of the page around it.
 *
 * Add a host here and nowhere else. One that is missing from a single app
 * gives a picture or clip that works in the preview and stays empty on stream,
 * with no error a streamer would see.
 */

/** Pictures widgets show but we don't host: Twitch badges, emotes, avatars and box art, the third-party emotes, and chat GIFs. */
export const WIDGET_IMAGE_HOSTS = [
  "https://static-cdn.jtvnw.net",
  "https://cdn.7tv.app",
  "https://cdn.betterttv.net",
  "https://cdn.frankerfacez.com",
  // Chat GIFs (channel.chat.message `gif` fragments) come from GIPHY.
  "https://*.giphy.com",
] as const;

/** The weather and geocoding APIs custom widgets may fetch() from. */
export const WIDGET_CONNECT_HOSTS = ["https://api.open-meteo.com", "https://nominatim.openstreetmap.org"] as const;

/** Our CDN: the media library in production, and the files templates and demos use in every environment. */
export const MEDIA_CDN = "https://cdn.streamwizard.org";

/**
 * Where Twitch's signed clip MP4s live, for the clips widget and the Workflow player. Matched by
 * wildcard: the CloudFront distribution is Twitch's to change, and a pinned
 * host would fail silently. Custom widgets don't get this host
 * (buildWidgetSrcdoc in @repo/ui).
 */
export const CLIP_VIDEO_HOST = "https://*.cloudfront.net";

/** Twitch's clip player, which the workflow step "Play a clip in my overlay" shows in a frame for clips Twitch gives no MP4 of. */
export const CLIP_PLAYER_HOST = "https://clips.twitch.tv";

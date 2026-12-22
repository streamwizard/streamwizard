export { PHProvider } from "./provider";
export { getPreviousPathname, PostHogPageView } from "./page-view";
export { initPostHog } from "./init";
export { identifyUser, resetUser } from "./identity";
export {
  CONSENT_GRANTED_EVENT,
  denyConsent,
  getConsentStatus,
  getReplaySessionId,
  grantConsent,
  hasGlobalPrivacyControl,
  hasGrantedConsent,
  onConsentGranted,
  resetCookieConsent,
  type ConsentStatus,
} from "./consent";
export { captureEvent, captureEventOnLeave, type AppEvent, type EventMap } from "./events";
export type { ContentProps, SetupBlockerAnswer } from "./event-map";
export { isInternalEmail } from "./internal";

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Workflows can start with a button in the StreamWizard Live phone app: pick "I press a button", choose a picture and color, and it shows in the drawer of the live view
- Workflows can do things on your phone in the StreamWizard Live app: show you a message, read text out loud, buzz or beep, mute the microphone, hide the camera, switch or zoom the camera, use two cameras and work the flashlight
- Workflows can take a photo with your phone while you are live, with a countdown if you want one. It goes to your media, and the next steps can use it, like a Discord message
- Demo mode: fire fake events at any widget from the overlay or widget editor, including looping simulators for a moving GPS track and a chat feed. Widgets no longer need their own demo mode.
- Twitch OAuth configured for local development

### Changed
- Dropped legacy app token columns from the database schema
- IRL GPS fixes are only stored while the streamer is live. The overlay still shows the live position before going live, but nothing is saved off stream (SW-76)
- Production sends one in twenty traces of the dashboard and its API to Sentry (SW-1179)
- Crashes and errors of the auto switcher and the ingest go to Sentry, without keys and tokens (SWIRL-518)
- Traces in Sentry no longer hold query strings, IP addresses or overlay addresses (SW-1179)
- Errors in Sentry show how many people they hit, by account ID only (SW-1177)
- Staging sends one in five traces to Sentry instead of all of them (SW-1178)
- Analytics calls and browser error reports leave our server with only the headers PostHog and Sentry need (SW-807)

### Fixed
- IRL field widgets never showed live GPS or went offline: the geo frame nests its status inside `payload`, but the consumer read it from the top level
- Auto-bootstrap Twitch app token on fresh deploy
- Missing `auth.users` trigger migrations
- CI build checks and PR workflows
- Services sent an extra error to Sentry for every sampled trace and lost the trace itself. The code that hides CMS preview links in Sentry events wrote to a read-only property and crashed. It now leaves the SDK's own objects alone and only writes values it changed, and an event it can't clean is dropped instead of reported as a new error
- Requests are described to Sentry by their route and browser only
- Traces and breadcrumbs in Sentry describe a database query by its table, operators and columns, not by its filter values and rows

## [0.1.0] - 2025-01-01

### Added
- Initial monorepo setup with REST API, WebSocket server, bot, web app, and overlay apps
- Supabase database pipeline with staging and production migration workflows
- Docker-based build checks for all apps
- Doppler integration for secrets management
- OSS community files (LICENSE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY)

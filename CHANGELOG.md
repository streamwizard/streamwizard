# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Demo mode: fire fake events at any widget from the overlay or widget editor, including looping simulators for a moving GPS track and a chat feed. Widgets no longer need their own demo mode.
- Twitch OAuth configured for local development

### Changed
- Dropped legacy app token columns from the database schema
- IRL GPS fixes are only stored while the streamer is live. The overlay still shows the live position before going live, but nothing is saved off stream (SW-76)

### Fixed
- IRL field widgets never showed live GPS or went offline: the geo frame nests its status inside `payload`, but the consumer read it from the top level
- Auto-bootstrap Twitch app token on fresh deploy
- Missing `auth.users` trigger migrations
- CI build checks and PR workflows
- Backend services sent an extra error to Sentry for every trace and lost the trace itself. The code that hides CMS preview links in Sentry events wrote to a read-only property and crashed. It now only writes values it changed
- Database queries reach Sentry without their filter values and row contents, in traces, breadcrumbs, errors and log lines

## [0.1.0] - 2025-01-01

### Added
- Initial monorepo setup with REST API, WebSocket server, bot, web app, and overlay apps
- Supabase database pipeline with staging and production migration workflows
- Docker-based build checks for all apps
- Doppler integration for secrets management
- OSS community files (LICENSE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY)
